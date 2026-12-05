import type {
  BlobPayload,
  BlobPayloadStore,
  BlobStorePutOptions,
  KeyValueStore,
  StorageDriver,
  TelemetryEvent,
  TelemetryQueryOptions,
  TelemetryRingBuffer,
  TelemetryRingBufferOptions,
} from "./types.js";
import { StorageError, StoragePayloadTooLargeError } from "./types.js";

const DEFAULT_MAX_BLOB_BYTES = 10 * 1024 * 1024; // 10 MiB
const DEFAULT_MAX_TELEMETRY_ENTRIES = 10_000;
const DEFAULT_MAX_POOL_SIZE = 10;
const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000;
// Amortized expired-row cleanup on write, matching the SQLite driver.
const BLOB_PRUNE_WRITE_INTERVAL = 64;

/**
 * Minimal structural types for the optional `pg` module. Keeping them local
 * means the published `.d.ts` never references `pg` types, so consumers who
 * only use the memory or SQLite drivers are not required to install `pg`.
 */
interface PgResult {
  rows: Array<Record<string, unknown>>;
  rowCount: number | null;
}

interface PgClient {
  query(text: string, values?: unknown[]): Promise<PgResult>;
  release(): void;
}

interface PgPool extends PgClient {
  connect(): Promise<PgClient>;
  end(): Promise<void>;
}

interface PgModule {
  Pool: new (config: Record<string, unknown>) => PgPool;
}

let pgModule: Promise<PgModule> | undefined;

async function loadPg(): Promise<PgModule> {
  if (!pgModule) {
    pgModule = import("pg").then(
      (module) => module as unknown as PgModule,
      (error: unknown) => {
        pgModule = undefined;
        throw new StorageError(
          "POSTGRES_DRIVER_MISSING",
          "The optional 'pg' package is required for the PostgreSQL storage driver. Install it with 'pnpm add pg' in the deployment that sets storage.driver: postgres.",
          { cause: error },
        );
      },
    );
  }
  return pgModule;
}

export interface PostgresStorageDriverOptions {
  /** PostgreSQL connection string. Treated as a secret; never logged. */
  url: string;
  maxPoolSize?: number | undefined;
  connectionTimeoutMs?: number | undefined;
  /** Enable TLS. Certificate verification follows node-postgres defaults. */
  ssl?: boolean | undefined;
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS chainmcp_kv (
    namespace text NOT NULL,
    tenant_id text NOT NULL DEFAULT '',
    key text NOT NULL,
    value text NOT NULL,
    created_at bigint NOT NULL,
    expires_at bigint,
    PRIMARY KEY (namespace, tenant_id, key)
  );
  CREATE INDEX IF NOT EXISTS chainmcp_kv_expires_at_idx
    ON chainmcp_kv (expires_at) WHERE expires_at IS NOT NULL;

  CREATE TABLE IF NOT EXISTS chainmcp_blobs (
    namespace text NOT NULL,
    handle text NOT NULL,
    tenant_id text NOT NULL DEFAULT '',
    principal_id text,
    data text NOT NULL,
    byte_size integer NOT NULL,
    created_at bigint NOT NULL,
    expires_at bigint,
    PRIMARY KEY (namespace, tenant_id, handle)
  );
  CREATE INDEX IF NOT EXISTS chainmcp_blobs_expires_at_idx
    ON chainmcp_blobs (expires_at) WHERE expires_at IS NOT NULL;

  CREATE TABLE IF NOT EXISTS chainmcp_telemetry (
    id text PRIMARY KEY,
    timestamp bigint NOT NULL,
    tenant_id text,
    tool_name text,
    duration_ms double precision,
    is_error boolean NOT NULL DEFAULT false,
    error_code text,
    cached boolean NOT NULL DEFAULT false,
    token_count integer,
    metadata text
  );
  CREATE INDEX IF NOT EXISTS chainmcp_telemetry_timestamp_idx
    ON chainmcp_telemetry (timestamp DESC);
  CREATE INDEX IF NOT EXISTS chainmcp_telemetry_tenant_timestamp_idx
    ON chainmcp_telemetry (tenant_id, timestamp DESC);
`;

function escapeLikePattern(prefix: string): string {
  return prefix.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export class PostgresKeyValueStore<T = unknown> implements KeyValueStore<T> {
  constructor(
    private readonly pool: PgPool,
    public readonly namespace: string,
  ) {}

  public async get(key: string, tenantId?: string): Promise<T | null> {
    const tid = tenantId ?? "";
    const result = await this.pool.query(
      `SELECT value, expires_at::double precision AS expires_at
       FROM chainmcp_kv
       WHERE namespace = $1 AND tenant_id = $2 AND key = $3`,
      [this.namespace, tid, key],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }

    const expiresAt = row.expires_at as number | null;
    if (expiresAt !== null && Date.now() > expiresAt) {
      await this.pool.query(
        `DELETE FROM chainmcp_kv
         WHERE namespace = $1 AND tenant_id = $2 AND key = $3`,
        [this.namespace, tid, key],
      );
      return null;
    }

    try {
      return JSON.parse(row.value as string) as T;
    } catch {
      return null;
    }
  }

  public async set(
    key: string,
    value: T,
    options?: { tenantId?: string | undefined; ttlMs?: number | undefined },
  ): Promise<void> {
    const tid = options?.tenantId ?? "";
    const now = Date.now();
    const expiresAt = options?.ttlMs ? now + options.ttlMs : null;
    const serialized = JSON.stringify(value);

    await this.pool.query(
      `INSERT INTO chainmcp_kv (namespace, tenant_id, key, value, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (namespace, tenant_id, key) DO UPDATE SET
         value = EXCLUDED.value,
         created_at = EXCLUDED.created_at,
         expires_at = EXCLUDED.expires_at`,
      [this.namespace, tid, key, serialized, now, expiresAt],
    );
  }

  public async delete(key: string, tenantId?: string): Promise<boolean> {
    const tid = tenantId ?? "";
    const result = await this.pool.query(
      `DELETE FROM chainmcp_kv
       WHERE namespace = $1 AND tenant_id = $2 AND key = $3`,
      [this.namespace, tid, key],
    );
    return (result.rowCount ?? 0) > 0;
  }

  public async list(options?: {
    tenantId?: string | undefined;
    prefix?: string | undefined;
    limit?: number | undefined;
  }): Promise<Array<{ key: string; value: T }>> {
    const tid = options?.tenantId ?? "";
    const limit = options?.limit ?? 100;
    const prefix = options?.prefix ?? "";
    const now = Date.now();

    const result = await this.pool.query(
      `SELECT key, value FROM chainmcp_kv
       WHERE namespace = $1 AND tenant_id = $2
         AND key LIKE $3 ESCAPE '\\'
         AND (expires_at IS NULL OR expires_at > $4)
       ORDER BY key ASC
       LIMIT $5`,
      [this.namespace, tid, `${escapeLikePattern(prefix)}%`, now, limit],
    );

    const results: Array<{ key: string; value: T }> = [];
    for (const row of result.rows) {
      try {
        results.push({
          key: row.key as string,
          value: JSON.parse(row.value as string) as T,
        });
      } catch {
        // Skip unparseable rows, matching the SQLite driver.
      }
    }
    return results;
  }

  public async clear(tenantId?: string): Promise<void> {
    if (tenantId !== undefined) {
      await this.pool.query(
        `DELETE FROM chainmcp_kv WHERE namespace = $1 AND tenant_id = $2`,
        [this.namespace, tenantId],
      );
    } else {
      await this.pool.query(`DELETE FROM chainmcp_kv WHERE namespace = $1`, [
        this.namespace,
      ]);
    }
  }
}

export class PostgresBlobPayloadStore implements BlobPayloadStore {
  private writesSincePrune = 0;

  constructor(
    private readonly pool: PgPool,
    public readonly namespace: string = "default",
  ) {}

  public async put(
    handle: string,
    data: string | Uint8Array,
    options?: BlobStorePutOptions,
  ): Promise<BlobPayload> {
    const strData =
      typeof data === "string" ? data : new TextDecoder().decode(data);
    const byteSize = Buffer.byteLength(strData, "utf8");
    const maxBytes = options?.maxByteSize ?? DEFAULT_MAX_BLOB_BYTES;

    if (byteSize > maxBytes) {
      throw new StoragePayloadTooLargeError(byteSize, maxBytes);
    }

    const tid = options?.tenantId ?? "";
    const pid = options?.principalId ?? null;
    const now = Date.now();
    const expiresAt = options?.ttlMs ? now + options.ttlMs : null;

    await this.pool.query(
      `INSERT INTO chainmcp_blobs
         (namespace, handle, tenant_id, principal_id, data, byte_size, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (namespace, tenant_id, handle) DO UPDATE SET
         principal_id = EXCLUDED.principal_id,
         data = EXCLUDED.data,
         byte_size = EXCLUDED.byte_size,
         created_at = EXCLUDED.created_at,
         expires_at = EXCLUDED.expires_at`,
      [this.namespace, handle, tid, pid, strData, byteSize, now, expiresAt],
    );

    this.writesSincePrune += 1;
    if (this.writesSincePrune >= BLOB_PRUNE_WRITE_INTERVAL) {
      this.writesSincePrune = 0;
      await this.pruneExpired();
    }

    return {
      handle,
      data: strData,
      byteSize,
      tenantId: options?.tenantId,
      principalId: options?.principalId,
      createdAt: now,
      expiresAt: expiresAt ?? undefined,
    };
  }

  public async get(
    handle: string,
    options?: {
      tenantId?: string | undefined;
      principalId?: string | undefined;
    },
  ): Promise<BlobPayload | null> {
    const tid = options?.tenantId ?? "";
    const result = await this.pool.query(
      `SELECT principal_id, data, byte_size,
              created_at::double precision AS created_at,
              expires_at::double precision AS expires_at
       FROM chainmcp_blobs
       WHERE namespace = $1 AND tenant_id = $2 AND handle = $3`,
      [this.namespace, tid, handle],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }

    const expiresAt = row.expires_at as number | null;
    if (expiresAt !== null && Date.now() > expiresAt) {
      await this.pool.query(
        `DELETE FROM chainmcp_blobs
         WHERE namespace = $1 AND tenant_id = $2 AND handle = $3`,
        [this.namespace, tid, handle],
      );
      return null;
    }

    if (options?.principalId && row.principal_id !== options.principalId) {
      return null;
    }

    return {
      handle,
      data: row.data as string,
      byteSize: row.byte_size as number,
      tenantId: options?.tenantId,
      principalId: (row.principal_id as string | null) ?? undefined,
      createdAt: row.created_at as number,
      expiresAt: (row.expires_at as number | null) ?? undefined,
    };
  }

  public async delete(
    handle: string,
    options?: {
      tenantId?: string | undefined;
      principalId?: string | undefined;
    },
  ): Promise<boolean> {
    const tid = options?.tenantId ?? "";
    const result = options?.principalId
      ? await this.pool.query(
          `DELETE FROM chainmcp_blobs
           WHERE namespace = $1 AND tenant_id = $2 AND handle = $3 AND principal_id = $4`,
          [this.namespace, tid, handle, options.principalId],
        )
      : await this.pool.query(
          `DELETE FROM chainmcp_blobs
           WHERE namespace = $1 AND tenant_id = $2 AND handle = $3`,
          [this.namespace, tid, handle],
        );
    return (result.rowCount ?? 0) > 0;
  }

  public async pruneExpired(): Promise<number> {
    const result = await this.pool.query(
      `DELETE FROM chainmcp_blobs
       WHERE namespace = $1 AND expires_at IS NOT NULL AND expires_at < $2`,
      [this.namespace, Date.now()],
    );
    return result.rowCount ?? 0;
  }
}

export class PostgresTelemetryRingBuffer implements TelemetryRingBuffer {
  private readonly maxEntries: number;

  constructor(
    private readonly pool: PgPool,
    options?: TelemetryRingBufferOptions,
  ) {
    this.maxEntries = options?.maxEntries ?? DEFAULT_MAX_TELEMETRY_ENTRIES;
  }

  private static readonly INSERT_SQL = `
    INSERT INTO chainmcp_telemetry
      (id, timestamp, tenant_id, tool_name, duration_ms, is_error, error_code, cached, token_count, metadata)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
  `;

  private static parameters(event: TelemetryEvent): unknown[] {
    return [
      event.id,
      event.timestamp,
      event.tenantId ?? null,
      event.toolName ?? null,
      event.durationMs ?? null,
      event.isError ?? false,
      event.errorCode ?? null,
      event.cached ?? false,
      event.tokenCount ?? null,
      event.metadata ? JSON.stringify(event.metadata) : null,
    ];
  }

  public async push(event: TelemetryEvent): Promise<void> {
    await this.pool.query(
      PostgresTelemetryRingBuffer.INSERT_SQL,
      PostgresTelemetryRingBuffer.parameters(event),
    );
    await this.pruneBuffer();
  }

  public async pushBatch(events: TelemetryEvent[]): Promise<void> {
    if (events.length === 0) return;

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      for (const event of events) {
        await client.query(
          PostgresTelemetryRingBuffer.INSERT_SQL,
          PostgresTelemetryRingBuffer.parameters(event),
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // The connection is already unusable; the original error wins.
      }
      throw error;
    } finally {
      client.release();
    }

    await this.pruneBuffer();
  }

  private async pruneBuffer(): Promise<void> {
    await this.pool.query(
      `DELETE FROM chainmcp_telemetry
       WHERE id IN (
         SELECT id FROM chainmcp_telemetry
         ORDER BY timestamp DESC, id DESC
         OFFSET $1
       )`,
      [this.maxEntries],
    );
  }

  public async query(
    options?: TelemetryQueryOptions,
  ): Promise<TelemetryEvent[]> {
    const params: unknown[] = [];
    const placeholder = (): string => `$${params.length + 1}`;

    let sql = `SELECT id, timestamp::double precision AS timestamp, tenant_id,
                      tool_name, duration_ms, is_error, error_code, cached,
                      token_count, metadata
               FROM chainmcp_telemetry WHERE 1=1`;

    if (options?.tenantId) {
      sql += ` AND tenant_id = ${placeholder()}`;
      params.push(options.tenantId);
    }
    if (options?.toolName) {
      sql += ` AND tool_name = ${placeholder()}`;
      params.push(options.toolName);
    }
    if (options?.since !== undefined) {
      sql += ` AND timestamp >= ${placeholder()}`;
      params.push(options.since);
    }
    if (options?.until !== undefined) {
      sql += ` AND timestamp <= ${placeholder()}`;
      params.push(options.until);
    }
    if (options?.isError !== undefined) {
      sql += ` AND is_error = ${placeholder()}`;
      params.push(options.isError);
    }

    const order = options?.order === "desc" ? "DESC" : "ASC";
    sql += ` ORDER BY timestamp ${order}, id ${order} LIMIT ${placeholder()}`;
    params.push(options?.limit ?? 100);

    if (options?.offset !== undefined && options.offset > 0) {
      sql += ` OFFSET ${placeholder()}`;
      params.push(options.offset);
    }

    const result = await this.pool.query(sql, params);
    return result.rows.map((row) => ({
      id: row.id as string,
      timestamp: row.timestamp as number,
      tenantId: (row.tenant_id as string | null) ?? undefined,
      toolName: (row.tool_name as string | null) ?? undefined,
      durationMs: (row.duration_ms as number | null) ?? undefined,
      isError: row.is_error === true,
      errorCode: (row.error_code as string | null) ?? undefined,
      cached: row.cached === true,
      tokenCount: (row.token_count as number | null) ?? undefined,
      metadata: row.metadata
        ? (JSON.parse(row.metadata as string) as Record<string, unknown>)
        : undefined,
    }));
  }

  public async clear(tenantId?: string): Promise<void> {
    if (tenantId) {
      await this.pool.query(
        "DELETE FROM chainmcp_telemetry WHERE tenant_id = $1",
        [tenantId],
      );
    } else {
      await this.pool.query("DELETE FROM chainmcp_telemetry");
    }
  }
}

export class PostgresStorageDriver implements StorageDriver {
  public readonly id = "postgres";
  public isConnected = false;

  private pool: PgPool | undefined = undefined;
  private readonly url: string;
  private readonly maxPoolSize: number;
  private readonly connectionTimeoutMs: number;
  private readonly ssl: boolean;

  private readonly kvStores = new Map<string, PostgresKeyValueStore<unknown>>();
  private readonly blobStores = new Map<string, PostgresBlobPayloadStore>();
  private telemetryBuffer: PostgresTelemetryRingBuffer | undefined = undefined;

  constructor(options: PostgresStorageDriverOptions) {
    if (!options.url || options.url.trim().length === 0) {
      throw new StorageError(
        "POSTGRES_URL_REQUIRED",
        "The PostgreSQL storage driver requires a connection URL.",
      );
    }
    try {
      const parsed = new URL(options.url);
      if (
        parsed.protocol !== "postgres:" &&
        parsed.protocol !== "postgresql:"
      ) {
        throw new StorageError(
          "POSTGRES_URL_INVALID",
          "The PostgreSQL storage URL must use the postgres: or postgresql: scheme.",
        );
      }
    } catch (error) {
      if (error instanceof StorageError) {
        throw error;
      }
      throw new StorageError(
        "POSTGRES_URL_INVALID",
        "The PostgreSQL storage URL is not a valid URL.",
        { cause: error },
      );
    }

    this.url = options.url;
    this.maxPoolSize = options.maxPoolSize ?? DEFAULT_MAX_POOL_SIZE;
    this.connectionTimeoutMs =
      options.connectionTimeoutMs ?? DEFAULT_CONNECTION_TIMEOUT_MS;
    this.ssl = options.ssl ?? false;
  }

  public async init(): Promise<void> {
    if (this.isConnected) {
      return;
    }

    const { Pool } = await loadPg();

    try {
      this.pool = new Pool({
        connectionString: this.url,
        max: this.maxPoolSize,
        connectionTimeoutMillis: this.connectionTimeoutMs,
        ssl: this.ssl,
      });
      await this.pool.query(SCHEMA_SQL);
      this.isConnected = true;
    } catch (error) {
      // Never include the connection string (it may carry a password) in the
      // message; node-postgres errors name hosts and users, not secrets.
      const message = error instanceof Error ? error.message : String(error);
      if (this.pool) {
        try {
          await this.pool.end();
        } catch {
          // Already broken; the original failure is what matters.
        }
        this.pool = undefined;
      }
      throw new StorageError(
        "POSTGRES_INIT_FAILED",
        `Failed to initialize PostgreSQL storage: ${message}`,
        { cause: error },
      );
    }
  }

  public async close(): Promise<void> {
    if (!this.isConnected || !this.pool) {
      return;
    }
    this.isConnected = false;
    this.kvStores.clear();
    this.blobStores.clear();
    this.telemetryBuffer = undefined;
    const pool = this.pool;
    this.pool = undefined;
    await pool.end();
  }

  public async ping(): Promise<boolean> {
    if (!this.isConnected || !this.pool) {
      return false;
    }
    try {
      const result = await this.pool.query("SELECT 1 AS alive");
      return result.rows[0]?.alive === 1;
    } catch {
      return false;
    }
  }

  public getKeyValueStore<T = unknown>(namespace: string): KeyValueStore<T> {
    if (!this.pool || !this.isConnected) {
      throw new StorageError(
        "NOT_CONNECTED",
        "Storage driver is not initialized",
      );
    }
    let store = this.kvStores.get(namespace);
    if (!store) {
      store = new PostgresKeyValueStore<unknown>(this.pool, namespace);
      this.kvStores.set(namespace, store);
    }
    return store as unknown as KeyValueStore<T>;
  }

  public getBlobPayloadStore(namespace: string = "default"): BlobPayloadStore {
    if (!this.pool || !this.isConnected) {
      throw new StorageError(
        "NOT_CONNECTED",
        "Storage driver is not initialized",
      );
    }
    let store = this.blobStores.get(namespace);
    if (!store) {
      store = new PostgresBlobPayloadStore(this.pool, namespace);
      this.blobStores.set(namespace, store);
    }
    return store;
  }

  public getTelemetryRingBuffer(
    options?: TelemetryRingBufferOptions,
  ): TelemetryRingBuffer {
    if (!this.pool || !this.isConnected) {
      throw new StorageError(
        "NOT_CONNECTED",
        "Storage driver is not initialized",
      );
    }
    if (!this.telemetryBuffer) {
      this.telemetryBuffer = new PostgresTelemetryRingBuffer(
        this.pool,
        options,
      );
    }
    return this.telemetryBuffer;
  }
}

export function createPostgresStorageDriver(
  options: PostgresStorageDriverOptions,
): PostgresStorageDriver {
  return new PostgresStorageDriver(options);
}
