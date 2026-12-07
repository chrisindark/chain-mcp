# High Availability

This page covers running `@chainmcp/gateway` as several identical replicas behind
a load balancer, sharing Redis for distributed policy and PostgreSQL for
persistence. It describes the validated topology, the results of the Milestone
15 load test, and the production runbook. The current boundaries are recorded in
[`docs/limitations.md`](./limitations.md).

> **Status:** data-plane HA is validated. The control plane is not shared yet:
> each replica publishes its own contract revisions, and revision IDs are
> generated per process. See [Known gaps](#known-gaps).

## Topology

```text
                 ┌──────────────────────────────┐
   MCP clients ──►  load balancer / ingress     │
                 └───────────────┬──────────────┘
                                 │  (sticky by mcp-session-id)
              ┌──────────────────┼──────────────────┐
              ▼                  ▼                  ▼
        ┌──────────┐      ┌──────────┐      ┌──────────┐
        │ gateway  │      │ gateway  │      │ gateway  │
        │ replica  │      │ replica  │      │ replica  │
        │    0     │      │    1     │      │    2     │
        └────┬─────┘      └────┬─────┘      └────┬─────┘
             │                 │                 │
             ├─────────────────┴─────────────────┤
             │                                   │
             ▼                                   ▼
      ┌─────────────┐                     ┌─────────────┐
      │   Redis 7+  │                     │ PostgreSQL  │
      │ quotas,     │                     │ KV, blobs,  │
      │ cache       │                     │ telemetry   │
      └─────────────┘                     └─────────────┘
```

Every replica runs the same gateway configuration and tool set. MCP sessions are
created inside a replica by the Streamable HTTP handler, so the ingress must
either use session affinity on `mcp-session-id` or accept that a client must
re-initialize after a replica is lost. Tool calls themselves are stateless and
can move between replicas.

## What is shared

| State                        | Backend                                        | Shared across replicas |
| ---------------------------- | ---------------------------------------------- | ---------------------- |
| Tenant/principal/tool quotas | Redis (`DistributedRateLimiter`, atomic Lua)   | Yes                    |
| Concurrency permits          | Redis (`DistributedRateLimiter`)               | Yes                    |
| Cached tool results          | Redis (`RedisCacheStore`)                      | Per revision ID only   |
| Control-plane key-value data | `PostgresStorageDriver` (`chainmcp_kv`)        | Yes                    |
| Result-handle payloads       | `PostgresStorageDriver` (`chainmcp_blobs`)     | Yes                    |
| Telemetry ring buffer        | `PostgresStorageDriver` (`chainmcp_telemetry`) | Yes                    |
| Contract revisions           | Process memory (per replica)                   | No                     |
| In-flight MCP sessions       | Process memory (per replica)                   | No                     |

The cache column is the important caveat: cache keys include the tool's
`contractRevision`. The gateway stamps a new revision ID per process
(timestamp + per-registry counter), so two replicas that independently publish
the same contract produce different revision IDs and do not reuse each other's
cache entries. Redis still provides a shared, bounded store (and survives a
replica restart within the TTL), but cross-replica cache reuse requires replicas
to agree on revision identity, which this release does not provide.

## Validated load test

`packages/gateway/tests/ha.integration.test.ts` is an opt-in integration suite.
It starts three independent gateway replicas, each with its own Postgres pool
and Redis client, serves MCP over Streamable HTTP on ephemeral ports, and drives
traffic through every replica. It runs in CI in the `ha-integration` job.

What it asserts:

1. **Sustained traffic:** 1,200 tool calls (400 per replica, 25-way concurrency
   per replica) complete without errors, and every replica executes its share.
2. **Global quotas:** 20 concurrent calls for one tenant, spread across all
   replicas, admit exactly the 12-call Redis quota and deny the rest. No replica
   executes more than the shared budget.
3. **Redis cache:** a repeated cacheable call on a replica is served from Redis
   (`miss` then `hit`) without re-executing the tool.
4. **PostgreSQL persistence:** a key-value record and a result-handle blob
   written through one replica are read through another; every replica's
   buffered telemetry lands in the shared ring buffer under the same run ID.
5. **Replica loss:** after one replica's clients, HTTP server, gateway, pool, and
   Redis client are closed, the surviving replicas keep serving calls and can
   still read the payload the lost replica wrote.

Local validation on 2026-12-07 (Node.js 22, `postgres:16-alpine`,
`redis:7-alpine`, one developer machine): 1,200 calls across three replicas,
p50 27.8–28.9 ms, p95 49.2–52.6 ms across two runs, all five assertions
passing. Latency is dominated by
MCP session handling and the per-call Redis rate-limit round trip; the numbers
are a regression baseline for this harness, not a universal throughput claim.

Run it locally:

```bash
docker run -d --name chainmcp-ha-pg \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_USER=postgres \
  -e POSTGRES_DB=chainmcp -p 5432:5432 postgres:16-alpine
docker run -d --name chainmcp-ha-redis -p 6379:6379 redis:7-alpine

CHAINMCP_TEST_POSTGRES_URL=postgres://postgres:postgres@127.0.0.1:5432/chainmcp \
CHAINMCP_TEST_REDIS_URL=redis://127.0.0.1:6379 \
  pnpm --filter @chainmcp/gateway exec vitest run tests/ha.integration.test.ts
```

Without both environment variables the suite is skipped, so `pnpm check` and
the default test run stay hermetic.

## Production runbook

### Sizing

- **PostgreSQL connections:** `replicas × maxPoolSize` must fit the server's
  `max_connections`, with headroom for operators and migrations. The driver
  defaults to `maxPoolSize: 10` per process; the HA suite uses 4 per replica.
  Lower the per-replica pool before adding replicas.
- **Redis connections:** each replica owns its client pool (default maximum 4
  connections per `createSimpleRedisClient`). Ensure the Redis
  `maxclients` limit covers `replicas × maxConnections`.
- **Telemetry:** the ring buffer keeps the newest 10,000 rows by default and
  prunes on every push. Size it deliberately with
  `getTelemetryRingBuffer({ maxEntries })`; the HA suite uses 50,000 so a run's
  events are not pruned mid-test.
- **Session affinity:** configure the ingress to hash on `mcp-session-id`, or
  keep a replica long enough for clients to re-initialize. A session is not
  resumable on another replica.

### Probes and shutdown

- Liveness: `GET /health` or `GET /livez`.
- Readiness: `GET /readyz` with Redis and Postgres checks wired through
  `buildReadinessDeps`/`readiness.deps`. A `fail-closed` Redis outage reports
  `503`; a `fail-open` limiter reports `200 degraded`.
- On `SIGTERM`, `serveHttp` stops admitting requests, drains in-flight calls for
  `server.shutdownTimeoutMs` (default 10 s), aborts `context.signal`, and closes
  the runtime, which flushes analytics and drains the config-created Redis
  client. Persisted handles and telemetry are already durable in PostgreSQL;
  in-memory contract revisions are not, so a replacement replica must publish
  them at startup.

### Redis outage behavior

- Rate limiting fails closed by default (`UPSTREAM_FAILURE`), protecting
  upstreams. `fail-open` keeps serving without strict quotas and reports
  `degraded` readiness.
- Cache reads/writes bypass on failure; a cache outage never fails an
  invocation.
- Quota keys carry a crash-safety TTL, so a lost Redis node cannot permanently
  block a tenant.

### PostgreSQL outage behavior

- Storage operations reject; calls that need a handle, control-plane record, or
  telemetry write surface the storage error (telemetry is best-effort and does
  not change tool results). Health and readiness checks should mark the replica
  not ready.
- The schema is created with idempotent `CREATE TABLE IF NOT EXISTS` statements.
  There is no migration runner yet: rolling out a schema change requires a
  versioned migration step before the release.

### Rolling deploys

1. Publish the new contract revision to every replica (same definitions).
2. Drain a replica: remove it from the load balancer, wait for in-flight calls,
   then send `SIGTERM`.
3. Replace it, let it publish its revisions and pass `/readyz`, then return it
   to rotation.
4. Repeat. Because revisions are process-local, this is a republish per
   replica, not a coordinated rollout; a client may see `tools/list_changed`
   during each step.

## Known gaps

- **No shared contract registry.** Revisions are in memory per replica and
  revision IDs are per process, so replicas do not share revisions or cache
  entries. A shared control plane (or persisted revision registry) is not
  implemented; see `docs/limitations.md`.
- **No automatic failover or leader election.** The load balancer and
  orchestrator own replica replacement.
- **No migration runner.** DDL is idempotent but unversioned.
- **No read/write splitting, connection retry, or cross-region topology.** The
  driver is a single-region pool per process.
- **Telemetry is best-effort.** A process that dies between metric emission and
  flush loses the buffered events.
- **No cross-replica session migration.** A session is bound to the replica that
  created it.

See also: [`docs/deployment.md`](./deployment.md),
[`docs/caching.md`](./caching.md), [`docs/rate-limiting.md`](./rate-limiting.md),
and [`docs/limitations.md`](./limitations.md).
