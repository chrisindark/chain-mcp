# ADR 0036 — Versioned PostgreSQL schema migrations

- **Status:** accepted
- **Date:** 2026-12-08
- **Supersedes:** none
- **Related:** ADR 0031 (storage package and persistence), ADR 0034 (PostgreSQL storage driver), ADR 0035 (shared contract revision identity)

## Context

ADR 0034 shipped `PostgresStorageDriver` with idempotent, unversioned DDL:
every `init()` ran `CREATE TABLE IF NOT EXISTS` for the three application
tables. That was enough for the first release, but it cannot carry the next
schema change:

- There is no record of what has been applied, so a column addition, index
  change, or backfill has no safe place to run.
- Several gateway replicas start at once. Two of them running DDL in parallel
  can race, and there is no way to tell whether one replica's schema matches
  another's.
- `docs/high-availability.md` and `docs/limitations.md` list "no migration
  runner" as a known gap, and `PRIORITIES.md` defers "schema migrations" until
  a decision exists.

The constraints that shape the decision:

- The storage package has no runtime dependencies beyond `@chainmcp/core`;
  `pg` stays an optional peer dependency loaded inside `init()`.
- Existing deployments already have the three tables. Adoption must not drop,
  recreate, or rewrite data.
- Multiple processes share one database. Migration execution must be exclusive,
  and a process that loses the race must observe the winner's work rather than
  re-run it.
- Migrations are schema, not data policy: they must not cache, and they must not
  touch credentials or contract content.

## Decision

1. **Migrations live in code, ordered and append-only.** `packages/storage/src/migrations.ts`
   exports `runPostgresMigrations(pool)` and keeps a private
   `POSTGRES_MIGRATIONS` list of `{ version, name, sql }`. Version 1 is the
   existing three-table schema, unchanged and still idempotent. New schema
   changes append a higher version; an applied migration is never edited.
2. **A ledger table records what ran.** `chainmcp_schema_migrations` has
   `version integer PRIMARY KEY`, `name text`, `checksum text`, and
   `applied_at bigint` (epoch milliseconds, matching the driver's timestamp
   convention). The table is created by the runner before any migration runs.
3. **`init()` applies pending migrations automatically.** No new configuration
   key is required; a configured `PostgresStorageDriver` cannot serve traffic on
   an unmigrated schema. `runPostgresMigrations` is exported so operators can
   also apply migrations from a dedicated job or init container against their
   own pool.
4. **One migrator at a time, via a PostgreSQL advisory lock.** The runner takes
   `pg_try_advisory_lock` on a fixed database-wide key, retrying for up to 30
   seconds, and releases it in a `finally`. Replicas that start together
   serialize: the winner applies, the losers wait and then read the ledger.
   Waiting is bounded so a stuck deploy fails loudly with
   `POSTGRES_MIGRATION_LOCK_TIMEOUT` instead of hanging forever.
5. **Migration and ledger row commit atomically.** Each pending migration runs
   inside `BEGIN` / `COMMIT` with its ledger `INSERT`; any failure rolls the
   migration back and throws `POSTGRES_MIGRATION_FAILED` naming the version and
   migration name. A partially applied migration is never recorded.
6. **Applied migrations are verified, not trusted.** Before applying anything,
   the runner reads the ledger and refuses to continue when:
   - the applied versions are not a contiguous `1..n` prefix
     (`POSTGRES_MIGRATION_OUT_OF_ORDER`);
   - a version is not known to the running release
     (`POSTGRES_MIGRATION_UNKNOWN_VERSION`); or
   - the SHA-256 checksum of `version\nname\nsql` differs from the recorded one
     (`POSTGRES_MIGRATION_CHECKSUM_MISMATCH`).
     This turns "the database was migrated by a newer build" and "someone edited
     an applied migration" into startup errors rather than silent divergence.
7. **Existing databases adopt the ledger in place.** Because migration 1 is the
   pre-runner DDL with `IF NOT EXISTS`, the first start after upgrade creates
   the ledger, applies migration 1 without changing existing tables or rows, and
   records it. There is no separate baseline or `stamp` step.
8. **No down migrations.** Rolling back a schema change means restoring a
   backup or shipping a forward migration that is backward compatible with the
   previous release. During a rolling deploy, every migration must be safe to
   run while old replicas still serve traffic.
9. **SQLite is out of scope.** The built-in SQLite driver keeps its idempotent
   DDL. This ADR is specifically the multi-replica PostgreSQL path; a SQLite
   file has a single writer and no shared fleet to coordinate.

## Configuration

No new configuration key. The behavior follows the existing driver:

```yaml
storage:
  enabled: true
  driver: postgres
  url: ${CHAINMCP_DATABASE_URL}
```

To run migrations outside application startup, call the exported runner with a
`pg` pool (for example from a Kubernetes init container or a release job):

```ts
import { Pool } from "pg";
import { runPostgresMigrations } from "@chainmcp/storage";

const pool = new Pool({ connectionString: process.env.CHAINMCP_DATABASE_URL });
const applied = await runPostgresMigrations(pool);
console.log(`Applied PostgreSQL migrations: ${applied.join(", ") || "none"}`);
await pool.end();
```

## Alternatives considered

- **Adopt an external migration tool (`node-pg-migrate`, Prisma Migrate,
  Flyway).** Rejected: it adds a toolchain, a second schema description, and a
  deployment dependency for a schema the driver can express in one list. The
  runner reuses the already-optional `pg` dependency.
- **Keep running `CREATE TABLE IF NOT EXISTS` at startup and document manual
  migrations.** Rejected: it cannot express an `ALTER TABLE`, and it leaves
  replicas with no way to verify that their schema matches.
- **Acquire a row lock in the ledger table.** Rejected: the ledger does not
  exist before the first migration, so the lock has to live at the database
  level. An advisory lock needs no bootstrap row and is released when the
  session ends even if a process crashes.
- **Re-run idempotent DDL on every start instead of a ledger.** Rejected: an
  `ALTER TABLE ... ADD COLUMN` is not idempotent without additional guards, and
  there is no audit of what ran.
- **Down migrations.** Rejected: they double the SQL surface and are rarely
  exercised before an incident. Backups and forward fixes are the documented
  rollback path.
- **Versioned SQL files on disk.** Rejected: the driver is published as a
  package; shipping SQL as code keeps the schema and the queries that depend on
  it in one reviewable artifact.

## Consequences

- A PostgreSQL-backed deployment now has a schema version, an audit row per
  migration, and a startup check that fails fast on drift.
- Operators must treat applied migrations as immutable. Editing one is a startup
  error, not a way to fix a mistake.
- Rollback is restore-or-forward, not `down`. `docs/migration-and-rollback.md`
  documents the order: migrate first, then roll replicas.
- Starting many replicas at once adds at most one advisory-lock wait; the loser
  re-reads the ledger and applies nothing.
- SQLite still has no schema version. `docs/limitations.md` keeps that boundary
  explicit.
- No migration CLI command ships yet; `runPostgresMigrations` is the supported
  programmatic entry point.

## Security implications

- Migration SQL is a constant in the package; no caller input, contract content,
  or credential is interpolated into it.
- Error messages contain the version, migration name, and database error text,
  never the connection string or credentials. `POSTGRES_INIT_FAILED` wrapping is
  bypassed for `StorageError` so the specific migration code survives.
- The advisory lock key is a fixed public constant and carries no tenant or
  credential data.
- Schema changes remain subject to the driver's existing tenant predicates and
  secret-handling rules; this ADR adds no new data access path.
