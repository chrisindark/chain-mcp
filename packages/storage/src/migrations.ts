import { createHash } from "node:crypto";

import { StorageError } from "./types.js";

/**
 * Structural subset of the `pg` pool used by the migration runner. Keeping it
 * local avoids leaking `pg` types into the published declarations, so consumers
 * that only use the memory or SQLite drivers never need `pg` installed.
 */
export interface PostgresMigrationQueryResult {
  rows: Array<Record<string, unknown>>;
  rowCount: number | null;
}

export interface PostgresMigrationClient {
  query(
    text: string,
    values?: unknown[],
  ): Promise<PostgresMigrationQueryResult>;
  release(): void;
}

export interface PostgresMigrationPool {
  connect(): Promise<PostgresMigrationClient>;
}

export interface PostgresSchemaMigration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATION_TABLE = "chainmcp_schema_migrations";
// Advisory locks are database-wide, so every replica racing to migrate serializes
// on this single key regardless of the application schema it uses.
const MIGRATION_LOCK_KEY = 7_654_321_012;
const MIGRATION_LOCK_TIMEOUT_MS = 30_000;
const MIGRATION_LOCK_RETRY_MS = 100;

/**
 * Ordered, append-only migrations. Never edit an applied migration: the runner
 * records its checksum and refuses to start when the SQL no longer matches.
 * New schema changes append a higher version.
 */
const POSTGRES_MIGRATIONS: readonly PostgresSchemaMigration[] = [
  {
    version: 1,
    name: "initial-schema",
    // Idempotent so databases created by the pre-runner driver adopt the ledger
    // without recreating tables or losing data.
    sql: `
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
    `,
  },
  {
    version: 2,
    name: "telemetry-contract-attribution",
    sql: `
      ALTER TABLE chainmcp_telemetry
        ADD COLUMN IF NOT EXISTS contract_name text;
      ALTER TABLE chainmcp_telemetry
        ADD COLUMN IF NOT EXISTS contract_revision text;
      ALTER TABLE chainmcp_telemetry
        ADD COLUMN IF NOT EXISTS bundle_id text;
      CREATE INDEX IF NOT EXISTS chainmcp_telemetry_contract_idx
        ON chainmcp_telemetry (contract_name, contract_revision, timestamp DESC);
      CREATE INDEX IF NOT EXISTS chainmcp_telemetry_bundle_timestamp_idx
        ON chainmcp_telemetry (bundle_id, timestamp DESC);
    `,
  },
];

function migrationChecksum(migration: PostgresSchemaMigration): string {
  return createHash("sha256")
    .update(`${migration.version}\n${migration.name}\n${migration.sql}`)
    .digest("hex");
}

async function acquireMigrationLock(
  client: PostgresMigrationClient,
): Promise<void> {
  const deadline = Date.now() + MIGRATION_LOCK_TIMEOUT_MS;
  for (;;) {
    const result = await client.query(
      "SELECT pg_try_advisory_lock($1) AS locked",
      [MIGRATION_LOCK_KEY],
    );
    if (result.rows[0]?.locked === true) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new StorageError(
        "POSTGRES_MIGRATION_LOCK_TIMEOUT",
        `Timed out after ${MIGRATION_LOCK_TIMEOUT_MS} ms waiting for another process to finish PostgreSQL schema migrations.`,
      );
    }
    await new Promise((resolve) =>
      setTimeout(resolve, MIGRATION_LOCK_RETRY_MS),
    );
  }
}

/**
 * Apply every pending migration in version order, returning the versions this
 * call applied. Safe to call from many replicas at once: a PostgreSQL advisory
 * lock serializes them, each migration and its ledger row commit atomically,
 * and already-applied migrations are verified by checksum rather than re-run.
 */
export async function runPostgresMigrations(
  pool: PostgresMigrationPool,
): Promise<number[]> {
  const client = await pool.connect();
  const applied: number[] = [];

  try {
    await acquireMigrationLock(client);
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS ${MIGRATION_TABLE} (
          version integer PRIMARY KEY,
          name text NOT NULL,
          checksum text NOT NULL,
          applied_at bigint NOT NULL
        )
      `);

      const existing = await client.query(
        `SELECT version, checksum FROM ${MIGRATION_TABLE} ORDER BY version ASC`,
      );
      const appliedChecksums = new Map<number, string>();
      for (const row of existing.rows) {
        appliedChecksums.set(Number(row.version), String(row.checksum));
      }

      // A ledger must be a contiguous prefix [1..n]. A gap or a version the
      // running code does not know means the database was migrated by a newer
      // release or edited by hand; refuse rather than apply steps out of order.
      const versions = [...appliedChecksums.keys()].sort((a, b) => a - b);
      for (const [index, version] of versions.entries()) {
        if (version !== index + 1) {
          throw new StorageError(
            "POSTGRES_MIGRATION_OUT_OF_ORDER",
            `PostgreSQL schema migration ledger is not contiguous: expected version ${index + 1} but found ${version}.`,
          );
        }
      }

      const known = new Map(
        POSTGRES_MIGRATIONS.map((migration) => [migration.version, migration]),
      );
      for (const version of versions) {
        const migration = known.get(version);
        if (!migration) {
          throw new StorageError(
            "POSTGRES_MIGRATION_UNKNOWN_VERSION",
            `The database records PostgreSQL schema migration ${version}, which this release does not know. Upgrade the application or restore a matching database.`,
          );
        }
        if (appliedChecksums.get(version) !== migrationChecksum(migration)) {
          throw new StorageError(
            "POSTGRES_MIGRATION_CHECKSUM_MISMATCH",
            `PostgreSQL schema migration ${version} (${migration.name}) was applied with different SQL. Applied migrations are immutable; append a new migration instead.`,
          );
        }
      }

      for (const migration of POSTGRES_MIGRATIONS) {
        if (appliedChecksums.has(migration.version)) {
          continue;
        }

        await client.query("BEGIN");
        try {
          await client.query(migration.sql);
          await client.query(
            `INSERT INTO ${MIGRATION_TABLE} (version, name, checksum, applied_at)
             VALUES ($1, $2, $3, $4)`,
            [
              migration.version,
              migration.name,
              migrationChecksum(migration),
              Date.now(),
            ],
          );
          await client.query("COMMIT");
        } catch (error) {
          try {
            await client.query("ROLLBACK");
          } catch {
            // The transaction is already unusable; the original error wins.
          }
          const message =
            error instanceof Error ? error.message : String(error);
          throw new StorageError(
            "POSTGRES_MIGRATION_FAILED",
            `Failed to apply PostgreSQL schema migration ${migration.version} (${migration.name}): ${message}`,
            { cause: error },
          );
        }
        applied.push(migration.version);
      }
    } finally {
      try {
        await client.query("SELECT pg_advisory_unlock($1)", [
          MIGRATION_LOCK_KEY,
        ]);
      } catch {
        // Closing the pooled connection releases a session-level lock anyway.
      }
    }
  } finally {
    client.release();
  }

  return applied;
}
