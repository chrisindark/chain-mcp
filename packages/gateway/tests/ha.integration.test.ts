import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createSimpleRedisClient,
  RedisCacheStore,
  type SimpleRedisClient,
} from "@chainmcp/cache-redis";
import type { MetricsSink, RuntimeEvent, ToolDefinition } from "@chainmcp/core";
import { DistributedRateLimiter } from "@chainmcp/rate-limit";
import {
  createBearerTokenVerifier,
  serveHttp,
  type ConnectedHttpServer,
} from "@chainmcp/server";
import {
  createPostgresStorageDriver,
  type PostgresStorageDriver,
  type TelemetryEvent,
} from "@chainmcp/storage";

import { DynamicGateway, KeyValueRevisionStore } from "../src/index.js";

/**
 * Milestone 15 high-availability validation.
 *
 * These tests run only when both services are supplied, for example:
 *
 *   CHAINMCP_TEST_POSTGRES_URL=postgres://postgres:postgres@127.0.0.1:5432/chainmcp \
 *   CHAINMCP_TEST_REDIS_URL=redis://127.0.0.1:6379 \
 *     pnpm --filter @chainmcp/gateway exec vitest run tests/ha.integration.test.ts
 *
 * The CI `ha-integration` job provides both services. The suite starts several
 * independent gateway replicas, each with its own Postgres pool and Redis
 * client, serves MCP over Streamable HTTP, and drives sustained traffic through
 * every replica. It asserts the properties an HA deployment depends on:
 *
 * - tenant quotas are enforced globally through Redis, not per replica;
 * - a cached result written by one replica is served from the shared Redis
 *   store by a different replica (`revisionIds: "content"`);
 * - result-handle payloads written by one replica are readable by another, and
 *   survive the loss of the replica that wrote them;
 * - telemetry from every replica lands in the shared Postgres ring buffer;
 * - the remaining replicas keep serving after one shuts down.
 *
 * Every replica is configured by publishing the same contract and tool
 * definitions at start-up. `revisionIds: "content"` makes those independent
 * publications derive the same revision IDs, so cache keys (which include
 * `contractRevision`) line up across replicas. A shared revision store backed
 * by PostgreSQL additionally replicates revision records and active pointers,
 * so activation, rollback, and disable converge across replicas; tool handlers
 * remain process-local by design. See `docs/high-availability.md`.
 */
const postgresUrl = process.env.CHAINMCP_TEST_POSTGRES_URL;
const redisUrl = process.env.CHAINMCP_TEST_REDIS_URL;
const describeHa = postgresUrl && redisUrl ? describe : describe.skip;

const REPLICA_COUNT = 3;
const LOAD_TENANT = "ha-load";
const QUOTA_TENANT = "ha-quota";
const CACHE_TENANT = "ha-cache";
const SHARED_PRINCIPAL = "ha-user";
const LOAD_REQUESTS_PER_REPLICA = 400;
const LOAD_CONCURRENCY = 25;
const TENANT_QUOTA = 12;
const CACHE_REVISION = "ha-cache-revision-1";

const TOKENS = {
  "ha-load-token": { tenantId: LOAD_TENANT, principalId: SHARED_PRINCIPAL },
  "ha-quota-token": { tenantId: QUOTA_TENANT, principalId: SHARED_PRINCIPAL },
  "ha-cache-token": { tenantId: CACHE_TENANT, principalId: SHARED_PRINCIPAL },
} as const;

type Tenant = typeof LOAD_TENANT | typeof QUOTA_TENANT | typeof CACHE_TENANT;

const TENANT_TOKENS: Record<Tenant, string> = {
  [LOAD_TENANT]: "ha-load-token",
  [QUOTA_TENANT]: "ha-quota-token",
  [CACHE_TENANT]: "ha-cache-token",
};

interface Replica {
  id: string;
  storage: PostgresStorageDriver;
  redis: SimpleRedisClient;
  gateway: DynamicGateway;
  server: ConnectedHttpServer;
  metrics: RecordingMetricsSink;
  /** Net tool executions that reached this replica, keyed by tool name. */
  executions: Map<string, number>;
  clients: Map<Tenant, Client>;
}

class RecordingMetricsSink implements MetricsSink {
  events: RuntimeEvent[] = [];

  record(event: RuntimeEvent): void {
    this.events.push(event);
  }
}

function toolFor(
  replicaId: string,
  executions: Map<string, number>,
  tenantId: Tenant,
  name: string,
  options: { cache?: boolean } = {},
): ToolDefinition {
  return {
    name,
    description: `HA validation tool ${name}`,
    inputSchema: {
      type: "object",
      properties: { seq: { type: "integer" } },
      required: ["seq"],
      additionalProperties: false,
    },
    operation: {},
    ownerTenantId: tenantId,
    ...(options.cache === undefined
      ? {}
      : { contractRevision: CACHE_REVISION, cache: { ttlSeconds: 60 } }),
    execute: async (input) => {
      const seq = (input as { seq: number }).seq;
      const count = (executions.get(name) ?? 0) + 1;
      executions.set(name, count);
      return { replica: replicaId, tool: name, seq, executions: count };
    },
  };
}

interface ParsedCall {
  isError: boolean;
  value?: Record<string, unknown>;
  text?: string;
}

function parseCallResult(result: {
  isError?: boolean | undefined;
  content?: unknown;
}): ParsedCall {
  const content = result.content as
    Array<{ type: string; text?: string }> | undefined;
  const text = content?.find((entry) => entry.type === "text")?.text;
  if (result.isError === true) {
    return { isError: true, ...(text !== undefined ? { text } : {}) };
  }
  if (text === undefined) {
    return { isError: false };
  }
  try {
    return {
      isError: false,
      value: JSON.parse(text) as Record<string, unknown>,
    };
  } catch {
    return { isError: false, text };
  }
}

async function callTool(
  replica: Replica,
  tenant: Tenant,
  name: string,
  args: Record<string, unknown>,
): Promise<ParsedCall> {
  const client = replica.clients.get(tenant);
  if (client === undefined) {
    throw new Error(`No client for tenant ${tenant}`);
  }
  const result = await client.callTool({ name, arguments: args });
  return parseCallResult(result);
}

async function runPool(
  total: number,
  concurrency: number,
  action: (index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, total) },
    async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= total) return;
        await action(index);
      }
    },
  );
  await Promise.all(workers);
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * ratio) - 1),
  );
  return sorted[index]!;
}

describeHa("Multi-replica gateway HA validation (integration)", () => {
  const runId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const namespace = (name: string) => `ha_${name}_${runId}`;
  const keyPrefix = `chainmcp:ha:${runId}:`;
  const replicas: Replica[] = [];

  const verifier = createBearerTokenVerifier({ tokens: { ...TOKENS } });

  beforeAll(async () => {
    for (let index = 0; index < REPLICA_COUNT; index += 1) {
      const id = `replica-${index}`;
      const storage = createPostgresStorageDriver({
        url: postgresUrl as string,
        maxPoolSize: 4,
      });
      await storage.init();
      // Fix a capacity large enough for the whole run on the first call,
      // because the driver caches the first ring buffer it builds.
      storage.getTelemetryRingBuffer({ maxEntries: 50_000 });

      const redis = createSimpleRedisClient({
        url: redisUrl as string,
        maxConnections: 8,
      });

      const metrics = new RecordingMetricsSink();
      const rateLimiter = new DistributedRateLimiter({
        client: redis,
        keyPrefix: `${keyPrefix}ratelimit:`,
        tenantQuota: (tenantId) =>
          tenantId === QUOTA_TENANT
            ? { maxRequests: TENANT_QUOTA, windowMs: 60_000 }
            : { maxRequests: 1_000_000, windowMs: 60_000 },
      });
      const cache = new RedisCacheStore({
        client: redis,
        keyPrefix: `${keyPrefix}cache:`,
      });

      const gateway = new DynamicGateway({
        rateLimiter,
        cache: {
          store: cache,
          authorizationPartition: () => "read",
        },
        metrics,
        revisionIds: "content",
        revisionStore: new KeyValueRevisionStore({
          store: storage.getKeyValueStore(namespace("revisions")),
        }),
      });
      const executions = new Map<string, number>();
      const destinationPolicy = {
        baseUrl: "https://ha.example.com",
        allowedHosts: ["ha.example.com"],
      };

      await gateway.publishContract({
        tenantId: LOAD_TENANT,
        contractName: "ha-load",
        tools: [toolFor(id, executions, LOAD_TENANT, "ha_echo")],
        destinationPolicy,
      });
      await gateway.publishContract({
        tenantId: QUOTA_TENANT,
        contractName: "ha-quota",
        tools: [toolFor(id, executions, QUOTA_TENANT, "ha_quota")],
        destinationPolicy,
      });
      await gateway.publishContract({
        tenantId: CACHE_TENANT,
        contractName: "ha-cache",
        tools: [
          toolFor(id, executions, CACHE_TENANT, "ha_read", { cache: true }),
        ],
        destinationPolicy,
      });

      const server = await serveHttp(
        gateway,
        {
          name: `ha-gateway-${id}`,
          version: "1.0.0",
          createContext: (request) => {
            const extra = (request.authInfo?.extra ?? {}) as {
              tenantId?: string;
            };
            return {
              requestId: String(request.id),
              tenantId: extra.tenantId ?? "unknown",
              principal: {
                id: request.authInfo?.clientId ?? "unknown",
                scopes: request.authInfo?.scopes ?? [],
              },
            };
          },
        },
        {
          port: 0,
          verifier,
          requireAuth: true,
        },
      );

      const replica: Replica = {
        id,
        storage,
        redis,
        gateway,
        server,
        metrics,
        executions,
        clients: new Map(),
      };

      for (const tenant of Object.keys(TENANT_TOKENS) as Tenant[]) {
        const client = new Client({
          name: `ha-client-${tenant}-${id}`,
          version: "1.0.0",
        });
        const transport = new StreamableHTTPClientTransport(server.url, {
          requestInit: {
            headers: {
              Authorization: `Bearer ${TENANT_TOKENS[tenant]}`,
            },
          },
        });
        await client.connect(transport);
        replica.clients.set(tenant, client);
      }

      replicas.push(replica);
    }
  }, 120_000);

  afterAll(async () => {
    for (const replica of replicas) {
      for (const client of replica.clients.values()) {
        await client.close().catch(() => {});
      }
      await replica.server.close().catch(() => {});
      await replica.gateway.close().catch(() => {});
      await replica.storage.close().catch(() => {});
      await replica.redis.close().catch(() => {});
    }
  }, 60_000);

  it("serves sustained traffic through every replica", async () => {
    const latencies: number[] = [];
    const responsesByReplica = new Map<string, number>();
    let calls = 0;

    await Promise.all(
      replicas.map(async (replica) => {
        await runPool(
          LOAD_REQUESTS_PER_REPLICA,
          LOAD_CONCURRENCY,
          async (seq) => {
            const started = performance.now();
            const parsed = await callTool(replica, LOAD_TENANT, "ha_echo", {
              seq,
            });
            latencies.push(performance.now() - started);
            calls += 1;
            expect(parsed.isError, parsed.text).toBe(false);
            expect(parsed.value?.replica).toBe(replica.id);
            expect(parsed.value?.seq).toBe(seq);
            responsesByReplica.set(
              replica.id,
              (responsesByReplica.get(replica.id) ?? 0) + 1,
            );
          },
        );
      }),
    );

    const sorted = [...latencies].sort((a, b) => a - b);
    const total = LOAD_REQUESTS_PER_REPLICA * REPLICA_COUNT;
    expect(calls).toBe(total);
    for (const replica of replicas) {
      expect(responsesByReplica.get(replica.id)).toBe(
        LOAD_REQUESTS_PER_REPLICA,
      );
      expect(replica.executions.get("ha_echo")).toBe(LOAD_REQUESTS_PER_REPLICA);
    }

    // Sanity bounds only; throughput is environment-dependent. The measured
    // p50/p95 are printed so a run can be recorded in the HA runbook.
    expect(percentile(sorted, 0.5)).toBeLessThan(2_000);
    expect(percentile(sorted, 0.95)).toBeLessThan(5_000);
    console.log(
      `[ha] ${total} calls across ${REPLICA_COUNT} replicas: ` +
        `p50=${percentile(sorted, 0.5).toFixed(1)}ms ` +
        `p95=${percentile(sorted, 0.95).toFixed(1)}ms`,
    );
  }, 120_000);

  it("enforces one tenant quota globally across all replicas", async () => {
    const attempts = TENANT_QUOTA + 8;
    const results = await Promise.all(
      Array.from({ length: attempts }, (_, index) =>
        callTool(replicas[index % REPLICA_COUNT]!, QUOTA_TENANT, "ha_quota", {
          seq: index,
        }),
      ),
    );

    const allowed = results.filter((result) => !result.isError);
    const denied = results.filter((result) => result.isError);
    expect(allowed).toHaveLength(TENANT_QUOTA);
    expect(denied).toHaveLength(attempts - TENANT_QUOTA);
    for (const result of denied) {
      expect(result.text).toMatch(/rate|quota|limit/i);
    }

    // The quota is consumed in Redis, so no replica executes more than the
    // shared budget even when the 20 attempts are spread across all of them.
    const executed = replicas.reduce(
      (sum, replica) => sum + (replica.executions.get("ha_quota") ?? 0),
      0,
    );
    expect(executed).toBe(TENANT_QUOTA);
  }, 60_000);

  it("serves repeated cacheable calls from the shared Redis store", async () => {
    const warm = await callTool(replicas[0]!, CACHE_TENANT, "ha_read", {
      seq: 7,
    });
    expect(warm.isError).toBe(false);
    expect(warm.value?.replica).toBe(replicas[0]!.id);
    expect(warm.value?.executions).toBe(1);

    const repeated = await callTool(replicas[0]!, CACHE_TENANT, "ha_read", {
      seq: 7,
    });
    expect(repeated.isError).toBe(false);
    expect(repeated.value).toEqual(warm.value);
    expect(replicas[0]!.executions.get("ha_read")).toBe(1);

    const outcomes = replicas[0]!.metrics.events
      .filter((event) => event.toolName === "ha_read")
      .map((event) => event.cacheOutcome);
    expect(outcomes).toEqual(["miss", "hit"]);

    // Independently bootstrapped replicas converge on one revision ID, so a
    // different replica reuses the Redis entry instead of executing upstream.
    expect(
      replicas[1]!.gateway
        .getRegistry()
        .getActiveRevision(CACHE_TENANT, "ha-cache")?.revisionId,
    ).toBe(
      replicas[0]!.gateway
        .getRegistry()
        .getActiveRevision(CACHE_TENANT, "ha-cache")?.revisionId,
    );

    const crossReplica = await callTool(replicas[1]!, CACHE_TENANT, "ha_read", {
      seq: 7,
    });
    expect(crossReplica.isError).toBe(false);
    expect(crossReplica.value).toEqual(warm.value);
    expect(replicas[1]!.executions.get("ha_read")).toBeUndefined();
    expect(
      replicas[1]!.metrics.events
        .filter((event) => event.toolName === "ha_read")
        .map((event) => event.cacheOutcome),
    ).toEqual(["hit"]);
  }, 60_000);

  it("converges revision activation, rollback, and disable across replicas", async () => {
    const policy = {
      baseUrl: "https://ha.example.com",
      allowedHosts: ["ha.example.com"],
    };
    const contractName = "ha-registry";
    const activeId = (replica: Replica) =>
      replica.gateway.getRegistry().getActiveRevision(LOAD_TENANT, contractName)
        ?.revisionId;

    for (const replica of replicas) {
      await replica.gateway.publishContract({
        tenantId: LOAD_TENANT,
        contractName,
        tools: [
          toolFor(
            replica.id,
            replica.executions,
            LOAD_TENANT,
            "ha_registry_v1",
          ),
        ],
        destinationPolicy: policy,
      });
    }
    const v1 = activeId(replicas[0]!);
    expect(v1).toBeDefined();
    for (const replica of replicas.slice(1)) {
      expect(activeId(replica)).toBe(v1);
    }

    for (const replica of replicas) {
      await replica.gateway.publishContract({
        tenantId: LOAD_TENANT,
        contractName,
        tools: [
          toolFor(
            replica.id,
            replica.executions,
            LOAD_TENANT,
            "ha_registry_v2",
          ),
        ],
        destinationPolicy: policy,
      });
    }
    const v2 = activeId(replicas[0]!);
    expect(v2).toBeDefined();
    expect(v2).not.toBe(v1);
    for (const replica of replicas.slice(1)) {
      expect(activeId(replica)).toBe(v2);
    }

    // Rolling back on one replica propagates to the others on the next sync.
    await replicas[0]!.gateway.rollbackContract(
      LOAD_TENANT,
      contractName,
      v1 as string,
    );
    for (const replica of replicas.slice(1)) {
      const sync = await replica.gateway.syncRevisions();
      expect(sync.errors).toEqual([]);
      expect(sync.missing).toEqual([]);
      expect(sync.activated).toContainEqual({
        tenantId: LOAD_TENANT,
        contractName,
        revisionId: v1,
      });
      expect(activeId(replica)).toBe(v1);
    }

    const rolledBackCall = await callTool(
      replicas[1]!,
      LOAD_TENANT,
      "ha_registry_v1",
      { seq: 1 },
    );
    expect(rolledBackCall.isError, rolledBackCall.text).toBe(false);
    expect(rolledBackCall.value?.replica).toBe(replicas[1]!.id);

    // Disabling on one replica also propagates, removing the tools.
    await replicas[0]!.gateway.disableContract(LOAD_TENANT, contractName);
    for (const replica of replicas.slice(1)) {
      const sync = await replica.gateway.syncRevisions();
      expect(sync.errors).toEqual([]);
      expect(sync.deactivated).toContainEqual({
        tenantId: LOAD_TENANT,
        contractName,
        revisionId: v1,
      });
      expect(activeId(replica)).toBeUndefined();
    }
    const disabledCall = await callTool(
      replicas[1]!,
      LOAD_TENANT,
      "ha_registry_v1",
      { seq: 2 },
    );
    expect(disabledCall.isError).toBe(true);
  }, 120_000);

  it("shares persisted state and telemetry through PostgreSQL", async () => {
    const kvNamespace = namespace("kv");
    await replicas[0]!.storage
      .getKeyValueStore<{ revision: string }>(kvNamespace)
      .set(
        "active_revision",
        { revision: CACHE_REVISION },
        {
          tenantId: LOAD_TENANT,
        },
      );
    expect(
      await replicas[1]!.storage
        .getKeyValueStore<{ revision: string }>(kvNamespace)
        .get("active_revision", LOAD_TENANT),
    ).toEqual({ revision: CACHE_REVISION });

    const blobNamespace = namespace("handles");
    const payload = JSON.stringify({
      rows: Array.from({ length: 200 }, (_, i) => i),
    });
    const handle = `rhv1.ha.${runId}`;
    await replicas[0]!.storage
      .getBlobPayloadStore(blobNamespace)
      .put(handle, payload, {
        tenantId: LOAD_TENANT,
        principalId: SHARED_PRINCIPAL,
      });
    const shared = await replicas[2]!.storage
      .getBlobPayloadStore(blobNamespace)
      .get(handle, { tenantId: LOAD_TENANT, principalId: SHARED_PRINCIPAL });
    expect(shared?.data).toBe(payload);

    // Flush each replica's buffered invocation telemetry into its own Postgres
    // driver; every replica points at the same database.
    let expectedEvents = 0;
    for (const replica of replicas) {
      const pending = replica.metrics.events.length;
      expectedEvents += pending;
      if (pending > 0) {
        const events: TelemetryEvent[] = replica.metrics.events.map(
          (event, index) => ({
            id: `${runId}:${replica.id}:${index}`,
            timestamp: event.timestamp,
            tenantId: event.tenantId,
            toolName: event.toolName,
            durationMs: event.durationMs,
            isError: event.outcome !== "success",
            cached: event.cacheOutcome === "hit",
            metadata: {
              runId,
              replica: replica.id,
              outcome: event.outcome,
            },
          }),
        );
        await replica.storage.getTelemetryRingBuffer().pushBatch(events);
        replica.metrics.events = [];
      }
    }
    expect(expectedEvents).toBeGreaterThan(0);

    // The database is shared with earlier runs; only this run's events count.
    const stored = (
      await replicas[1]!.storage
        .getTelemetryRingBuffer()
        .query({ limit: 100_000 })
    ).filter((event) => event.metadata?.runId === runId);
    expect(stored).toHaveLength(expectedEvents);
    const observedReplicas = new Set(
      stored.map((event) => event.metadata?.replica as string | undefined),
    );
    expect([...observedReplicas].sort()).toEqual(
      replicas.map((replica) => replica.id).sort(),
    );
  }, 60_000);

  it("keeps serving after a replica is lost", async () => {
    const lost = replicas[0]!;
    for (const client of lost.clients.values()) {
      await client.close();
    }
    lost.clients.clear();
    await lost.server.close();
    await lost.gateway.close();
    await lost.storage.close();
    await lost.redis.close();

    const survivors = replicas.slice(1);
    const results = await Promise.all(
      survivors.map((replica) =>
        callTool(replica, LOAD_TENANT, "ha_echo", { seq: 1 }),
      ),
    );
    for (const [index, result] of results.entries()) {
      expect(result.isError, result.text).toBe(false);
      expect(result.value?.replica).toBe(survivors[index]!.id);
    }

    // A payload written through the lost replica is still readable.
    const blobNamespace = namespace("handles");
    const persisted = await survivors[1]!.storage
      .getBlobPayloadStore(blobNamespace)
      .get(`rhv1.ha.${runId}`, {
        tenantId: LOAD_TENANT,
        principalId: SHARED_PRINCIPAL,
      });
    expect(persisted).not.toBeNull();
  }, 60_000);
});
