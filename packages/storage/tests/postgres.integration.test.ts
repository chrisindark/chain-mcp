import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  createPostgresStorageDriver,
  runPostgresMigrations,
  StorageError,
  StoragePayloadTooLargeError,
} from "../src/index.js";

/**
 * These run only when `CHAINMCP_TEST_POSTGRES_URL` is set, for example:
 *
 *   CHAINMCP_TEST_POSTGRES_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres \
 *     pnpm --filter @chainmcp/storage test
 *
 * The CI `postgres-integration` job provides the service database.
 */
const postgresUrl = process.env.CHAINMCP_TEST_POSTGRES_URL;
const describePostgres = postgresUrl ? describe : describe.skip;

describePostgres("PostgresStorageDriver (integration)", () => {
  const url = postgresUrl as string;
  const runId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const namespace = (name: string) => `${name}_${runId}`;

  let storage: ReturnType<typeof createPostgresStorageDriver>;
  // A separate pool for inspecting what the driver actually left in the tables.
  let observer: Pool;

  beforeAll(async () => {
    storage = createPostgresStorageDriver({ url, maxPoolSize: 4 });
    await storage.init();
    observer = new Pool({ connectionString: url, max: 2 });
  });

  afterAll(async () => {
    if (!storage) return;
    await storage.getTelemetryRingBuffer().clear();
    await storage.close();
    await observer.end();
  });

  beforeEach(async () => {
    // The driver caches the first ring buffer it builds, so fix the capacity
    // here rather than relying on the per-test options.
    await storage.getTelemetryRingBuffer({ maxEntries: 4 }).clear();
  });

  it("verifies lifecycle, ping, and the uninitialized guard", async () => {
    expect(storage.id).toBe("postgres");
    expect(storage.isConnected).toBe(true);
    expect(await storage.ping()).toBe(true);

    // init() runs the versioned runner; adopting a database created before the
    // ledger existed records the baseline migration without recreating tables.
    const ledger = await observer.query<{ version: number }>(
      "SELECT version FROM chainmcp_schema_migrations ORDER BY version",
    );
    expect(ledger.rows.map((row) => row.version)).toEqual([1, 2]);

    const uninit = createPostgresStorageDriver({ url });
    expect(() => uninit.getKeyValueStore("x")).toThrow(
      "Storage driver is not initialized",
    );
    expect(await uninit.ping()).toBe(false);
  });

  it("rejects invalid connection URLs without echoing them", () => {
    expect(() => createPostgresStorageDriver({ url: "" })).toThrow(
      StorageError,
    );
    expect(() =>
      createPostgresStorageDriver({ url: "mysql://user:secret@db/x" }),
    ).toThrow(/postgres:/);
    expect(() => createPostgresStorageDriver({ url: "not a url" })).toThrow(
      /not a valid URL/,
    );
  });

  it("fails init with a stable code and no password in the message", async () => {
    const failing = createPostgresStorageDriver({
      // Port 1 is closed; the password must never appear in diagnostics.
      url: "postgres://chainmcp:sup3r-s3cret@127.0.0.1:1/chainmcp",
      connectionTimeoutMs: 2_000,
    });
    await expect(failing.init()).rejects.toMatchObject({
      code: "POSTGRES_INIT_FAILED",
    });
    await failing.init().catch((error: Error) => {
      expect(error.message).not.toContain("sup3r-s3cret");
    });
  });

  it("handles key-value CRUD, tenant isolation, prefix listing, and TTL", async () => {
    const kv = storage.getKeyValueStore<{ name: string }>(namespace("kv"));

    await kv.set("item-1", { name: "Alice" }, { tenantId: "tenant-a" });
    await kv.set("item-1", { name: "Bob" }, { tenantId: "tenant-b" });
    await kv.set("global-1", { name: "Global" });

    expect(await kv.get("item-1", "tenant-a")).toEqual({ name: "Alice" });
    expect(await kv.get("item-1", "tenant-b")).toEqual({ name: "Bob" });
    expect(await kv.get("item-1")).toBeNull();
    expect(await kv.get("global-1")).toEqual({ name: "Global" });

    await kv.set("item-1", { name: "Alice2" }, { tenantId: "tenant-a" });
    expect(await kv.get("item-1", "tenant-a")).toEqual({ name: "Alice2" });

    await kv.set("pref_a", { name: "A" }, { tenantId: "tenant-a" });
    await kv.set("pref_b", { name: "B" }, { tenantId: "tenant-a" });
    await kv.set("other", { name: "C" }, { tenantId: "tenant-a" });
    const listed = await kv.list({ tenantId: "tenant-a", prefix: "pref_" });
    expect(listed.map((entry) => entry.key)).toEqual(["pref_a", "pref_b"]);

    // LIKE metacharacters in a prefix are treated literally.
    await kv.set("100%_done", { name: "literal" }, { tenantId: "tenant-a" });
    await kv.set("100xdone", { name: "wildcard" }, { tenantId: "tenant-a" });
    const literal = await kv.list({ tenantId: "tenant-a", prefix: "100%_" });
    expect(literal.map((entry) => entry.key)).toEqual(["100%_done"]);

    expect(await kv.delete("item-1", "tenant-a")).toBe(true);
    expect(await kv.delete("item-1", "tenant-a")).toBe(false);
    expect(await kv.get("item-1", "tenant-b")).toEqual({ name: "Bob" });

    await kv.set("short-lived", { name: "Fast" }, { ttlMs: 25 });
    expect(await kv.get("short-lived")).toEqual({ name: "Fast" });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(await kv.get("short-lived")).toBeNull();

    await kv.clear("tenant-b");
    expect(await kv.get("item-1", "tenant-b")).toBeNull();
    await kv.clear();
    expect(await kv.list({ tenantId: "tenant-a" })).toEqual([]);
  });

  it("handles blobs with caps, principal scoping, TTL, and amortized pruning", async () => {
    const blobs = storage.getBlobPayloadStore(namespace("blobs"));

    await expect(
      blobs.put("too-large", "xyz", { maxByteSize: 2 }),
    ).rejects.toThrow(StoragePayloadTooLargeError);

    await blobs.put("rhv1.abc", '{"status":"ok"}', {
      tenantId: "t1",
      principalId: "user-1",
    });
    const entry = await blobs.get("rhv1.abc", {
      tenantId: "t1",
      principalId: "user-1",
    });
    expect(entry?.data).toBe('{"status":"ok"}');
    expect(entry?.byteSize).toBe(15);
    expect(entry?.createdAt).toBeGreaterThan(0);

    expect(
      await blobs.get("rhv1.abc", { tenantId: "t1", principalId: "user-2" }),
    ).toBeNull();
    expect(await blobs.get("rhv1.abc", { tenantId: "t2" })).toBeNull();

    expect(
      await blobs.delete("rhv1.abc", { tenantId: "t1", principalId: "wrong" }),
    ).toBe(false);
    expect(
      await blobs.delete("rhv1.abc", { tenantId: "t1", principalId: "user-1" }),
    ).toBe(true);
    expect(await blobs.get("rhv1.abc", { tenantId: "t1" })).toBeNull();

    await blobs.put("rhv1.expired", "temp", { ttlMs: 20 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await blobs.get("rhv1.expired")).toBeNull();
    expect(await blobs.pruneExpired()).toBe(0);

    // Writes trigger the amortized sweep every 64 operations, so expired rows
    // stay bounded below one interval rather than accumulating forever.
    for (let index = 0; index < 64; index += 1) {
      await blobs.put(`rhv1.sweep.${index}`, "expired", { ttlMs: -1 });
    }
    expect(await blobs.pruneExpired()).toBeLessThan(64);
    expect(await blobs.pruneExpired()).toBe(0);
  });

  it("handles telemetry batching, ring capacity, filters, and pagination", async () => {
    const ring = storage.getTelemetryRingBuffer();

    await ring.push({
      id: "ev-1",
      timestamp: 100,
      tenantId: "t1",
      toolName: "fetch_data",
      durationMs: 12.5,
      cached: false,
      metadata: { region: "eu" },
    });

    await ring.pushBatch([
      { id: "ev-2", timestamp: 200, tenantId: "t1", toolName: "post_data" },
      { id: "ev-3", timestamp: 300, tenantId: "t2", toolName: "fetch_data" },
      { id: "ev-4", timestamp: 400, tenantId: "t1", toolName: "fetch_data" },
      {
        id: "ev-5",
        timestamp: 500,
        tenantId: "t1",
        toolName: "fetch_data",
        contractName: "bundle:core",
        contractRevision: "rev-2",
        bundleId: "core",
        isError: true,
        errorCode: "UPSTREAM_FAILURE",
        tokenCount: 42,
        cached: true,
      },
    ]);

    const all = await ring.query();
    expect(all.map((event) => event.id)).toEqual([
      "ev-2",
      "ev-3",
      "ev-4",
      "ev-5",
    ]);

    const first = all[0]!;
    expect(first.tenantId).toBe("t1");
    expect(first.toolName).toBe("post_data");

    const t1 = await ring.query({ tenantId: "t1" });
    expect(t1.map((event) => event.id)).toEqual(["ev-2", "ev-4", "ev-5"]);

    const tools = await ring.query({ toolName: "fetch_data" });
    expect(tools.map((event) => event.id)).toEqual(["ev-3", "ev-4", "ev-5"]);

    const errors = await ring.query({ isError: true });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      id: "ev-5",
      isError: true,
      cached: true,
      errorCode: "UPSTREAM_FAILURE",
      tokenCount: 42,
      contractName: "bundle:core",
      contractRevision: "rev-2",
      bundleId: "core",
    });

    const attributed = await ring.query({
      contractName: "bundle:core",
      contractRevision: "rev-2",
      bundleId: "core",
    });
    expect(attributed.map((event) => event.id)).toEqual(["ev-5"]);

    const bounded = await ring.query({ since: 250, until: 450 });
    expect(bounded.map((event) => event.id)).toEqual(["ev-3", "ev-4"]);

    const desc = await ring.query({ order: "desc", limit: 2 });
    expect(desc.map((event) => event.id)).toEqual(["ev-5", "ev-4"]);

    const offset = await ring.query({ order: "desc", offset: 1, limit: 2 });
    expect(offset.map((event) => event.id)).toEqual(["ev-4", "ev-3"]);

    // Capacity 4 keeps the newest four rows; ev-1 was already pushed out.
    await ring.push({ id: "ev-6", timestamp: 600, tenantId: "t2" });
    const afterPrune = await ring.query();
    expect(afterPrune.map((event) => event.id)).toEqual([
      "ev-3",
      "ev-4",
      "ev-5",
      "ev-6",
    ]);

    await ring.clear("t2");
    expect((await ring.query()).map((event) => event.id)).toEqual([
      "ev-4",
      "ev-5",
    ]);
  });

  it("PostgreSQL retention soak: keeps live blob rows and bytes bounded under sustained short-TTL writes", async () => {
    const soakNamespace = namespace("soak-blobs");
    const blobs = storage.getBlobPayloadStore(soakNamespace);
    const payload = JSON.stringify({
      records: Array.from({ length: 86 }, (_, index) => ({
        id: index,
        name: `record-${index}`,
        active: index % 2 === 0,
      })),
    });
    const payloadBytes = Buffer.byteLength(payload, "utf8");

    const batches = 8;
    const perBatch = 200;
    const totalWrites = batches * perBatch;
    const writtenBytes = totalWrites * payloadBytes;
    const ttlMs = 100;

    const measure = async (): Promise<{ rows: number; bytes: number }> => {
      const result = await observer.query<{ rows: string; bytes: string }>(
        `SELECT COUNT(*)::text AS rows,
                COALESCE(SUM(byte_size), 0)::text AS bytes
         FROM chainmcp_blobs WHERE namespace = $1`,
        [soakNamespace],
      );
      const row = result.rows[0]!;
      return { rows: Number(row.rows), bytes: Number(row.bytes) };
    };

    let peakRows = 0;
    let peakBytes = 0;
    let handle = 0;
    try {
      for (let batch = 0; batch < batches; batch += 1) {
        for (let index = 0; index < perBatch; index += 1) {
          handle += 1;
          await blobs.put(`rhv1.soak-${handle}`, payload, {
            tenantId: "tenant-soak",
            principalId: "load",
            ttlMs,
          });
        }
        const live = await measure();
        peakRows = Math.max(peakRows, live.rows);
        peakBytes = Math.max(peakBytes, live.bytes);
        // Age the batch past its TTL; the next batch's amortized write-time
        // sweep reclaims it without any background job.
        await new Promise((resolve) => setTimeout(resolve, ttlMs + 40));
      }

      // Retention is TTL-bounded, not traffic-bounded: the live set never
      // approaches the volume written, and the retained bytes stay proportional
      // to one batch rather than to everything written.
      expect(peakRows).toBeLessThan(totalWrites / 2);
      expect(peakBytes).toBeLessThan(writtenBytes / 2);

      await new Promise((resolve) => setTimeout(resolve, ttlMs + 40));
      expect(await blobs.pruneExpired()).toBeGreaterThanOrEqual(0);
      expect(await measure()).toEqual({ rows: 0, bytes: 0 });
      expect(await blobs.get(`rhv1.soak-${handle}`)).toBeNull();
    } finally {
      await observer.query("DELETE FROM chainmcp_blobs WHERE namespace = $1", [
        soakNamespace,
      ]);
    }
  }, 30_000);

  it("PostgreSQL retention soak: keeps the telemetry ring bounded under sustained pushes", async () => {
    const maxEntries = 250;
    // The driver caches the first ring buffer it builds, and the shared
    // instance is already pinned to capacity 4 by `beforeEach`. Use a dedicated
    // driver so this soak exercises its own retention capacity.
    const soakStorage = createPostgresStorageDriver({ url, maxPoolSize: 2 });
    await soakStorage.init();
    try {
      const ring = soakStorage.getTelemetryRingBuffer({ maxEntries });
      await ring.clear();

      const batches = 30;
      const perBatch = 100;
      // Strictly increasing timestamps keep "newest" unambiguous even when a
      // batch lands inside one wall-clock millisecond.
      const baseTimestamp = Date.now();
      let lastId = "";
      for (let batch = 0; batch < batches; batch += 1) {
        const events = Array.from({ length: perBatch }, (_, index) => {
          lastId = `soak-ev-${batch}-${index}`;
          return {
            id: lastId,
            timestamp: baseTimestamp + batch * perBatch + index,
            tenantId: "tenant-soak",
            toolName: "soak_tool",
          };
        });
        await ring.pushBatch(events);
      }

      const retained = await ring.query({ limit: maxEntries + 100 });
      expect(retained).toHaveLength(maxEntries);
      expect(retained[retained.length - 1]?.id).toBe(lastId);

      const count = await observer.query<{ count: string }>(
        "SELECT COUNT(*)::text AS count FROM chainmcp_telemetry",
      );
      expect(Number(count.rows[0]!.count)).toBe(maxEntries);

      await ring.clear();
    } finally {
      await soakStorage.close();
    }
  }, 30_000);

  it("survives a close and reopen against the same database", async () => {
    const kvNamespace = namespace("persist");
    const kv = storage.getKeyValueStore(kvNamespace);
    await kv.set("order_api", { version: "1.0.0" }, { tenantId: "tenant-x" });
    await storage
      .getBlobPayloadStore(kvNamespace)
      .put("rhv1.persistent", "payload-data", { tenantId: "tenant-x" });

    await storage.close();
    expect(storage.isConnected).toBe(false);
    expect(await storage.ping()).toBe(false);

    storage = createPostgresStorageDriver({ url, maxPoolSize: 4 });
    await storage.init();

    expect(
      await storage.getKeyValueStore(kvNamespace).get("order_api", "tenant-x"),
    ).toEqual({ version: "1.0.0" });
    const blob = await storage
      .getBlobPayloadStore(kvNamespace)
      .get("rhv1.persistent", { tenantId: "tenant-x" });
    expect(blob?.data).toBe("payload-data");
  });
});

describePostgres("PostgreSQL schema migrations (integration)", () => {
  const url = postgresUrl as string;
  const runId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let admin: Pool;
  const schemaPools: Pool[] = [];
  const schemas: string[] = [];
  let schemaCounter = 0;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url, max: 2 });
  });

  afterAll(async () => {
    for (const pool of schemaPools) {
      await pool.end();
    }
    for (const schema of schemas) {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    }
    await admin.end();
  });

  // Each test gets an empty schema on a connection whose search_path points at
  // it, so migrations run against a genuinely fresh namespace without requiring
  // CREATEDB privileges or touching the shared application tables.
  async function createSchema(): Promise<string> {
    schemaCounter += 1;
    const schema = `chainmcp_mig_${runId}_${schemaCounter}`;
    await admin.query(`CREATE SCHEMA "${schema}"`);
    schemas.push(schema);
    return schema;
  }

  function createPool(schema: string): Pool {
    const pool = new Pool({
      connectionString: url,
      max: 2,
      options: `-c search_path=${schema}`,
    });
    schemaPools.push(pool);
    return pool;
  }

  async function createSchemaPool(): Promise<Pool> {
    return createPool(await createSchema());
  }

  it("applies the baseline migration once and verifies the ledger on repeat runs", async () => {
    const pool = await createSchemaPool();

    expect(await runPostgresMigrations(pool)).toEqual([1, 2]);
    // Idempotent: a second start applies nothing and does not duplicate rows.
    expect(await runPostgresMigrations(pool)).toEqual([]);

    const ledger = await pool.query<{
      version: number;
      name: string;
      checksum: string;
      applied_at: string;
    }>(
      "SELECT version, name, checksum, applied_at FROM chainmcp_schema_migrations ORDER BY version",
    );
    expect(ledger.rows).toHaveLength(2);
    expect(ledger.rows[0]).toMatchObject({
      version: 1,
      name: "initial-schema",
    });
    expect(ledger.rows[1]).toMatchObject({
      version: 2,
      name: "telemetry-contract-attribution",
    });
    for (const row of ledger.rows) {
      expect(row.checksum).toMatch(/^[a-f0-9]{64}$/);
      expect(Number(row.applied_at)).toBeGreaterThan(0);
    }

    const tables = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = current_schema() ORDER BY table_name`,
    );
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      "chainmcp_blobs",
      "chainmcp_kv",
      "chainmcp_schema_migrations",
      "chainmcp_telemetry",
    ]);
  });

  it("adopts a pre-runner database in place without touching existing data", async () => {
    const pool = await createSchemaPool();
    // The exact table a release before the runner would have created.
    await pool.query(`
      CREATE TABLE chainmcp_kv (
        namespace text NOT NULL,
        tenant_id text NOT NULL DEFAULT '',
        key text NOT NULL,
        value text NOT NULL,
        created_at bigint NOT NULL,
        expires_at bigint,
        PRIMARY KEY (namespace, tenant_id, key)
      )
    `);
    await pool.query(
      `INSERT INTO chainmcp_kv (namespace, tenant_id, key, value, created_at, expires_at)
       VALUES ('legacy', 'tenant-a', 'kept', '"survives"', 1, NULL)`,
    );

    expect(await runPostgresMigrations(pool)).toEqual([1, 2]);

    const kept = await pool.query<{ value: string }>(
      "SELECT value FROM chainmcp_kv WHERE namespace = 'legacy' AND key = 'kept'",
    );
    expect(kept.rows[0]!.value).toBe('"survives"');
    const ledger = await pool.query<{ version: number }>(
      "SELECT version FROM chainmcp_schema_migrations",
    );
    expect(ledger.rows.map((row) => row.version)).toEqual([1, 2]);
  });

  it("serializes concurrent replicas through the advisory lock", async () => {
    const schema = await createSchema();
    const first = createPool(schema);
    const second = createPool(schema);

    const [firstApplied, secondApplied] = await Promise.all([
      runPostgresMigrations(first),
      runPostgresMigrations(second),
    ]);

    // Exactly one process applies the migration; the other waits, then sees it.
    expect([...firstApplied, ...secondApplied]).toEqual([1, 2]);
    const ledger = await first.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM chainmcp_schema_migrations",
    );
    expect(ledger.rows[0]!.count).toBe("2");
  });

  it("refuses to run when an applied migration was edited", async () => {
    const pool = await createSchemaPool();
    await runPostgresMigrations(pool);
    await pool.query(
      "UPDATE chainmcp_schema_migrations SET checksum = 'tampered' WHERE version = 1",
    );

    await expect(runPostgresMigrations(pool)).rejects.toMatchObject({
      code: "POSTGRES_MIGRATION_CHECKSUM_MISMATCH",
    });
  });

  it("refuses a ledger from a newer release and a gap in the recorded versions", async () => {
    const pool = await createSchemaPool();
    await runPostgresMigrations(pool);

    // Unknown but contiguous: the running release does not know this version.
    await pool.query(
      `INSERT INTO chainmcp_schema_migrations (version, name, checksum, applied_at)
       VALUES (3, 'from-the-future', 'unknown', 0)`,
    );
    await expect(runPostgresMigrations(pool)).rejects.toMatchObject({
      code: "POSTGRES_MIGRATION_UNKNOWN_VERSION",
    });
    await pool.query(
      "DELETE FROM chainmcp_schema_migrations WHERE version = 3",
    );

    // Contiguity is required even when the versions themselves are known.
    await pool.query(
      `INSERT INTO chainmcp_schema_migrations (version, name, checksum, applied_at)
       VALUES (4, 'gap', 'unknown', 0)`,
    );
    await expect(runPostgresMigrations(pool)).rejects.toMatchObject({
      code: "POSTGRES_MIGRATION_OUT_OF_ORDER",
    });
  });
});
