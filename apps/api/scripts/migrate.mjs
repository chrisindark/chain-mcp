#!/usr/bin/env node
// Runs ordered SQL migrations strictly inside the `chain_mcp` schema so
// sibling services sharing the database (e.g. echo-gate in `public`) are untouched.
//
// Usage:
//   node scripts/migrate.mjs                  # apply all pending migrations
//   node scripts/migrate.mjs --status         # read-only list of APPLIED/PENDING migrations
//   node scripts/migrate.mjs --to=0001        # apply incrementally up to migration 0001
//   node scripts/migrate.mjs --to 0002        # apply incrementally up to migration 0002

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  MIGRATIONS_DIR,
  applyRolePassword,
  assertAppDbPasswordAllowed,
  createMigrationClient,
  listMigrationFiles,
  loadApiEnv,
  parseMigrationArgs,
  resolveAppDbRole,
  resolveMigrationDatabaseUrl,
  resolveMigrationTarget,
  selectMigrationsUpTo,
} from "./db-client.mjs";

const SCHEMA = "chain_mcp";
const MIGRATION_TABLE = `${SCHEMA}.schema_migrations`;
// Distinct 64-bit advisory lock key for chain_mcp control-plane migrations.
const ADVISORY_LOCK_KEY = "9182736455123";

function sha256(content) {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

async function ensureMigrationsTable(client) {
  await client.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA};`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${MIGRATION_TABLE} (
      filename text PRIMARY KEY,
      checksum text NOT NULL,
      execution_ms integer NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

async function fetchApplied(client) {
  const { rows } = await client.query(
    `SELECT filename, checksum, applied_at FROM ${MIGRATION_TABLE} ORDER BY filename ASC`,
  );
  return new Map(rows.map((row) => [row.filename, row]));
}

async function printStatus(client) {
  const files = listMigrationFiles();
  const { rows } = await client.query(
    `SELECT to_regclass('${MIGRATION_TABLE}') AS tbl;`,
  );
  const applied = rows[0]?.tbl ? await fetchApplied(client) : new Map();

  if (files.length === 0) {
    console.log(`No migration files found in ${MIGRATIONS_DIR}`);
    return false;
  }

  let drifted = false;
  console.log(`Migration status (${SCHEMA}):`);
  for (const file of files) {
    const content = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    const checksum = sha256(content);
    const record = applied.get(file);
    if (!record) {
      console.log(`  [PENDING] ${file}`);
    } else if (record.checksum !== checksum) {
      drifted = true;
      console.log(
        `  [DRIFT!]  ${file} (applied ${new Date(record.applied_at).toISOString()}, checksum mismatch)`,
      );
    } else {
      console.log(
        `  [APPLIED] ${file} (${new Date(record.applied_at).toISOString()})`,
      );
    }
  }
  return drifted;
}

async function applyConfiguredAppPassword(client) {
  const role = resolveAppDbRole();
  const exists = await client.query(
    "SELECT 1 FROM pg_roles WHERE rolname = $1",
    [role],
  );
  if (exists.rowCount === 0) {
    if (role !== "chainmcp_app") {
      throw new Error(
        `APP_DB_ROLE '${role}' does not exist. The current migrations create the least-privilege role chainmcp_app; either use that role or create/configure '${role}' and its RLS policies explicitly.`,
      );
    }
    return;
  }
  if (role === "postgres") {
    console.log(
      "Skipping password rotation for the postgres owner role (migrations use it directly).",
    );
    return;
  }
  if (role !== "chainmcp_app") {
    console.warn(
      `Warning: RLS policies and grants are provisioned for chainmcp_app; ensure '${role}' has equivalent grants/policies.`,
    );
  }
  const password = process.env.APP_DB_PASSWORD?.trim();
  if (!password) {
    console.warn(
      `Warning: role ${role} exists but APP_DB_PASSWORD is not set. Run "pnpm --filter @chainmcp/api db:set-role-password" before starting the API.`,
    );
    return;
  }
  assertAppDbPasswordAllowed(password);
  await applyRolePassword(client, role, password);
  console.log(`Configured password for database role ${role}.`);
}

async function runMigrations(client, targetFile = null) {
  const allFiles = listMigrationFiles();
  const files = targetFile
    ? selectMigrationsUpTo(allFiles, targetFile)
    : allFiles;
  if (files.length === 0) {
    console.log(`No migration files found in ${MIGRATIONS_DIR}`);
    return;
  }

  const lockTimeout = process.env.MIGRATION_LOCK_TIMEOUT?.trim() || "5s";
  await client.query("SET statement_timeout = 0;");
  await client.query(
    `SET lock_timeout = '${lockTimeout.replace(/'/g, "''")}';`,
  );
  await client.query("SELECT pg_advisory_lock($1::bigint);", [
    ADVISORY_LOCK_KEY,
  ]);

  try {
    await ensureMigrationsTable(client);
    const applied = await fetchApplied(client);
    let appliedCount = 0;

    if (targetFile) {
      console.log(
        `Applying ${SCHEMA} migrations up to ${targetFile} (${files.length} file(s) in range)...`,
      );
    }

    for (const file of files) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
      const checksum = sha256(sql);
      const existing = applied.get(file);
      if (existing) {
        if (existing.checksum !== checksum) {
          throw new Error(
            `Checksum mismatch for already-applied migration "${file}". Never edit an applied migration; append a new numbered migration instead.`,
          );
        }
        continue;
      }

      const startedAt = Date.now();
      await client.query("BEGIN;");
      try {
        await client.query(sql);
        const elapsedMs = Date.now() - startedAt;
        await client.query(
          `INSERT INTO ${MIGRATION_TABLE} (filename, checksum, execution_ms) VALUES ($1, $2, $3);`,
          [file, checksum, elapsedMs],
        );
        await client.query("COMMIT;");
      } catch (error) {
        await client.query("ROLLBACK;");
        throw error;
      }
      appliedCount += 1;
      console.log(`Applied ${SCHEMA}/${file} in ${Date.now() - startedAt}ms.`);
    }

    if (appliedCount === 0) {
      console.log(
        targetFile
          ? `No pending migrations up to ${targetFile}.`
          : `Schema ${SCHEMA} is up to date (0 pending migrations).`,
      );
    } else {
      console.log(
        `Successfully applied ${appliedCount} migration(s)${targetFile ? ` up to ${targetFile}` : ""}.`,
      );
    }

    await applyConfiguredAppPassword(client);
  } finally {
    await client
      .query("SELECT pg_advisory_unlock($1::bigint);", [ADVISORY_LOCK_KEY])
      .catch(() => {});
  }
}

async function main() {
  const { statusOnly, target } = parseMigrationArgs(process.argv.slice(2));
  // Validate target before loading env or opening a DB connection.
  const targetFile = target
    ? resolveMigrationTarget(listMigrationFiles(), target)
    : null;

  const loaded = loadApiEnv();
  if (loaded.length > 0) {
    console.log(
      `Loaded env from: ${loaded.map((file) => path.basename(file)).join(", ")} (NODE_ENV=${process.env.NODE_ENV || "development"})`,
    );
  }

  if (!statusOnly) {
    const configuredPassword = process.env.APP_DB_PASSWORD?.trim();
    if (configuredPassword) {
      assertAppDbPasswordAllowed(configuredPassword);
    }
  }

  const client = createMigrationClient(resolveMigrationDatabaseUrl());
  await client.connect();
  try {
    if (statusOnly) {
      const drifted = await printStatus(client);
      if (drifted) {
        process.exitCode = 1;
      }
    } else {
      await runMigrations(client, targetFile);
    }
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("Migration failed:", error.message);
  process.exitCode = 1;
});
