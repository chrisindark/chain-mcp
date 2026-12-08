# High Availability

This page covers running `@chainmcp/gateway` as several identical replicas behind
a load balancer, sharing Redis for distributed policy and PostgreSQL for
persistence. It describes the validated topology, the results of the Milestone
15 load test, and the production runbook. The current boundaries are recorded in
[`docs/limitations.md`](./limitations.md).

> **Status:** data-plane HA is validated. The control plane is not shared yet:
> each replica publishes its own contract revisions. Set
> `revisionIds: "content"` so independent replicas derive the same revision IDs
> and reuse each other's cached results (ADR 0035). See
> [Known gaps](#known-gaps).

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

| State                        | Backend                                        | Shared across replicas              |
| ---------------------------- | ---------------------------------------------- | ----------------------------------- |
| Tenant/principal/tool quotas | Redis (`DistributedRateLimiter`, atomic Lua)   | Yes                                 |
| Concurrency permits          | Redis (`DistributedRateLimiter`)               | Yes                                 |
| Cached tool results          | Redis (`RedisCacheStore`)                      | With content-addressed revision IDs |
| Control-plane key-value data | `PostgresStorageDriver` (`chainmcp_kv`)        | Yes                                 |
| Result-handle payloads       | `PostgresStorageDriver` (`chainmcp_blobs`)     | Yes                                 |
| Telemetry ring buffer        | `PostgresStorageDriver` (`chainmcp_telemetry`) | Yes                                 |
| Contract revisions           | Process memory (per replica)                   | No                                  |
| In-flight MCP sessions       | Process memory (per replica)                   | No                                  |

The cache row is the important caveat: cache keys include the tool's
`contractRevision`. By default the gateway stamps a revision ID per process
(timestamp + per-registry counter), so two replicas that independently publish
the same contract produce different revision IDs and do not reuse each other's
cache entries.

Every replica of a multi-replica deployment should therefore set
`revisionIds: "content"` in `gateway.config.yaml` (or pass
`revisionIds: "content"` to `new DynamicGateway()`):

```yaml
revisionIds: content
contracts:
  - name: petstore
    tenantId: tenant-1
    spec: ./petstore.yaml
    destination:
      baseUrl: https://api.petstore.com
      allowedHosts: [api.petstore.com]
```

With content addressing, the revision ID is a digest of the contract content
and policy, so independently bootstrapped replicas that publish identical
content derive the same ID and share revision-partitioned cache entries.
Republishing unchanged content is idempotent: it reuses the existing revision,
its original `createdAt`/metadata, and one history entry. The registry itself
is still process-local; nothing is replicated between replicas. See ADR 0035.

Cache reuse assumes identical content means identical behavior. Manually
supplied tools with the same name, description, and input schema but different
handler code derive the same revision ID, so publish the same contract everywhere
you enable content addressing.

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
   (`miss` then `hit`) without re-executing the tool, and a second replica with
   the shared content-addressed revision ID serves the first replica's entry
   (`hit`) without executing it.
4. **PostgreSQL persistence:** a key-value record and a result-handle blob
   written through one replica are read through another; every replica's
   buffered telemetry lands in the shared ring buffer under the same run ID.
5. **Replica loss:** after one replica's clients, HTTP server, gateway, pool, and
   Redis client are closed, the surviving replicas keep serving calls and can
   still read the payload the lost replica wrote.

The suite uses `revisionIds: "content"` on every replica, so assertions 3 and 5
cover the shared revision identity rather than only same-replica cache hits.

Validation on 2026-12-08 with content-addressed revision IDs confirmed the
cross-replica cache hit in addition to the baseline below.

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
- The schema is versioned. `init()` applies pending migrations from the
  append-only ledger in `chainmcp_schema_migrations`, holding a PostgreSQL
  advisory lock so replicas that start together serialize. Each migration and
  its ledger row commit atomically, and applied checksums are verified on every
  start (ADR 0036). Existing databases adopt the baseline in place. Failures
  carry a stable code (`POSTGRES_MIGRATION_CHECKSUM_MISMATCH`,
  `POSTGRES_MIGRATION_UNKNOWN_VERSION`, `POSTGRES_MIGRATION_OUT_OF_ORDER`,
  `POSTGRES_MIGRATION_FAILED`, `POSTGRES_MIGRATION_LOCK_TIMEOUT`) and mark the
  replica not ready.

### Schema migrations

Migrations run automatically on `init()`, so in the normal case no extra step is
needed. To run them separately, point a release job or init container at
`runPostgresMigrations(pool)`; the same advisory lock and ledger apply.

Rules for a zero-downtime change:

1. Back up the database before releasing a migration.
2. Ship a migration that is backward compatible with the replicas still running
   the previous release (add nullable columns, add indexes, backfill, then
   tighten in a later release).
3. Never edit an applied migration. The runner hashes `version\nname\nsql`; an
   edit fails startup instead of being re-applied. Append a new version instead.
4. There are no down migrations. Roll back by restoring the backup or shipping a
   forward fix; see `docs/migration-and-rollback.md`.

Replicas starting together serialize on one advisory lock; the first applies
pending versions, the rest wait (up to 30 seconds) and then re-read the ledger.

### Rolling deploys

1. Apply pending schema migrations, then publish the new contract revision to
   every replica (same definitions).
2. Drain a replica: remove it from the load balancer, wait for in-flight calls,
   then send `SIGTERM`.
3. Replace it, let it publish its revisions and pass `/readyz`, then return it
   to rotation.
4. Repeat. Because revisions are process-local, this is a republish per
   replica, not a coordinated rollout; a client may see `tools/list_changed`
   during each step.

When `revisionIds: "content"` is enabled, roll every replica to the same
contract content. A mixed fleet (old and new content) publishes two different
revision IDs and simply does not share cache entries between them, which is safe
but loses the reuse until the rollout completes. Switching strategies changes
every revision ID once, so existing cache entries become unreachable and expire
by TTL.

## Known gaps

- **No shared contract registry.** Revisions are in memory per replica. Content
  addressing (`revisionIds: "content"`, ADR 0035) makes independently
  bootstrapped replicas agree on revision IDs, so they can reuse cached
  results, but the revisions themselves are not replicated. A persisted
  revision registry is not implemented; see `docs/limitations.md`.
- **No automatic failover or leader election.** The load balancer and
  orchestrator own replica replacement.
- **No down migrations or standalone migration command.** The PostgreSQL
  ledger is forward-only; rollback means restoring a backup or shipping a
  forward fix. SQLite remains unversioned. See ADR 0036.
- **No read/write splitting, connection retry, or cross-region topology.** The
  driver is a single-region pool per process.
- **Telemetry is best-effort.** A process that dies between metric emission and
  flush loses the buffered events.
- **No cross-replica session migration.** A session is bound to the replica that
  created it.

See also: [`docs/deployment.md`](./deployment.md),
[`docs/caching.md`](./caching.md), [`docs/rate-limiting.md`](./rate-limiting.md),
and [`docs/limitations.md`](./limitations.md).
