# ADR 0034 — PostgreSQL storage driver

- **Status:** accepted
- **Date:** 2026-12-05
- **Supersedes:** none
- **Related:** ADR 0031 (storage package and persistence), ADR 0026 (dynamic gateway), ADR 0032 (telemetry and OTLP sink)

## Context

ADR 0031 defined `@chainmcp/storage` with three drivers planned: memory,
SQLite WAL, and PostgreSQL. Only the first two shipped. `PostgresStorageDriver`
was left unimplemented, and `docs/limitations.md` records that a
multi-replica gateway therefore has no shared persistence: descriptor
revisions, result handles, and telemetry are process-local (memory) or
single-writer (SQLite WAL), which makes replica failover unsafe.

Milestone 15 keeps one unchecked item — high-availability validation of a
multi-replica gateway backed by Postgres and Redis — and `AGENTS.md` requires a
new decision and ADR before PostgreSQL work starts. This ADR is that decision.

Constraints that shaped it:

- `@chainmcp/storage` deliberately has no runtime dependencies beyond
  `@chainmcp/core`; SQLite uses the Node 22 built-in `node:sqlite`.
  Node has no built-in PostgreSQL client, and implementing the wire protocol
  (TLS, SCRAM-SHA-256, extended query protocol, COPY) is out of scope and
  unsafe to hand-roll.
- The `StorageDriver` interfaces are already asynchronous, so a networked
  driver fits without changing callers.
- SQLite and memory are the behavioral reference: same table names, same
  column meanings, same tenant scoping, same TTL semantics. Users move between
  drivers by changing configuration, not code.
- The connection string contains a password, so it must participate in the
  existing `${VAR}` secret-field machinery and must never be printed.

## Decision

1. **Optional peer dependency on `pg` (node-postgres).** `@chainmcp/storage`
   declares `pg` as an optional peer dependency and a development dependency,
   and imports it lazily inside `init()` via dynamic `import("pg")`. Installs
   that only use memory or SQLite pull no PostgreSQL dependency. When `pg` is
   absent and a Postgres driver is configured, `init()` fails with the stable
   `StorageError` code `POSTGRES_DRIVER_MISSING` naming the missing package.
2. **Same three tables and columns as SQLite**, created idempotently with
   `CREATE TABLE IF NOT EXISTS` on `init()`:
   `chainmcp_kv`, `chainmcp_blobs`, `chainmcp_telemetry`. Primary keys,
   upsert targets, tenant defaults (`''`), and the `(namespace, tenant_id, key)`
   / `(namespace, tenant_id, handle)` uniqueness match the SQLite schema
   exactly, so the same application code and the same revision stores work
   against either driver.
3. **Epoch milliseconds are stored as `bigint`, not `timestamptz`.** The
   interfaces speak `number` milliseconds. `bigint` preserves that contract
   without timezone conversion or DST/clock drift, and `::double precision`
   casts in reads return exact values for current epoch timestamps (well below
   2^53). `node-postgres` returns `int8` as a string by default; the driver
   casts instead of installing a global type parser, so it cannot surprise
   other `pg` users in the same process.
4. **JSON documents stay `text`, not `jsonb`.** `BlobPayloadStore.data` must
   round-trip byte-for-byte (the JSON-navigation layer hashes and re-serves
   it), and `jsonb` reorders keys and discards duplicates. Content is opaque
   to the database, as with SQLite.
5. **Tenant isolation is enforced in every statement**, not by Row-Level
   Security. Every query includes `tenant_id = $n` (empty string for global
   rows), and the indexes are tenant-first: `(tenant_id, timestamp DESC)` for
   telemetry, primary keys for key-value and blobs. RLS is deliberately not
   enabled because the driver may connect as a single application role and
   because RLS would require a per-connection session variable, which the
   shared pool does not provide safely.
6. **Retention mirrors the SQLite implementation.** Expired key-value and blob
   rows are deleted on read, and expired blobs are pruned on write every 64
   operations (partial indexes on `expires_at` keep that cheap). The telemetry
   ring buffer trims to the newest `maxEntries` rows after each push or batch
   with an `OFFSET`-based delete, and batched pushes run in a single
   transaction on a dedicated pooled client. No background job is required.
7. **Connection handling.** The driver accepts `url`, `maxPoolSize` (default
   10), `connectionTimeoutMs` (default 10 s), and `ssl` (default: driver
   default, i.e. no TLS unless requested). `close()` ends the pool once and
   drops cached store handles. `ping()` issues `SELECT 1`.

## Configuration

```yaml
storage:
  enabled: true
  driver: postgres
  url: ${CHAINMCP_DATABASE_URL}
  maxPoolSize: 10
  ssl: true
```

`storage.url` is a designated secret field: `${VAR}` / `${VAR:-default}`
references resolve through `resolveConfigSecrets`, `chainmcp config explain`
prints it redacted, and `chainmcp doctor` reports an unresolved variable as a
failure naming the variable, never the value.

## Alternatives considered

- **Implement the PostgreSQL wire protocol in-tree.** Rejected: SCRAM auth,
  TLS negotiation, and the extended query protocol are large, security-critical
  surfaces; a subtle bug would be worse than a dependency.
- **Require `pg` as a hard dependency.** Rejected: every memory/SQLite install
  would pay for a driver it never loads, contradicting the package's
  zero-extra-dependency posture.
- **Use an ORM or query builder.** Rejected in ADR 0031 (startup cost,
  opacity) and again here: the schema is six statements.
- **Store timestamps as `timestamptz`.** Rejected: it introduces a second time
  representation and timezone conversion for a value the API defines as epoch
  milliseconds.
- **Enable RLS with `set_config` per transaction.** Rejected as the default:
  requires wrapping every query in a transaction, and a missed wrap silently
  widens visibility. Application-level predicates are auditable in one file.

## Consequences

- A gateway can run multiple replicas against one Postgres database; descriptor
  revisions and result handles are shared, and telemetry is queryable across
  replicas.
- Users must install `pg` (`pnpm add pg`) and provide a connection string.
  Missing `pg` fails at startup with a stable code rather than a module error.
- DDL is idempotent but unversioned: there is no migration runner, so future
  column changes need an explicit migration path. Documented in
  `docs/limitations.md`.
- Pool sizing is per process; total connections are `replicas × maxPoolSize`
  and must fit the server's `max_connections`.
- No automatic failover or read/write splitting; connection retry is left to
  the pool and the caller.

## Security implications

- The connection string is treated as a secret: never logged, never included
  in error messages, and redacted by `config explain`.
- Tenant predicates are mandatory and covered by cross-tenant tests.
- Payload byte caps (`StoragePayloadTooLargeError`) and TTL are enforced before
  any row is written, same as SQLite.
- Nothing in this driver changes credential storage: upstream credentials are
  still handled by `@chainmcp/auth`, never by the storage layer.

## Follow-up actions

- High-availability validation (Milestone 15 item 1) still needs a sustained
  load test of multiple gateway replicas against Postgres and Redis. This ADR
  makes that test possible; it does not perform it.
- A migration runner becomes necessary before the first schema change after
  this release. **Update (2026-12-08):** implemented in ADR 0036; the
  unversioned-DDL consequences above describe the state at the time of this
  decision.
