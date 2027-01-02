#!/usr/bin/env node
// Rotates the password of the least-privilege runtime DB role (default: chainmcp_app).
// Never logs passwords or connection URLs.

import {
  applyRolePassword,
  assertAppDbPasswordAllowed,
  createMigrationClient,
  loadApiEnv,
  resolveAppDbRole,
  resolveMigrationDatabaseUrl,
} from "./db-client.mjs";

function urlPassword(connectionString) {
  try {
    return decodeURIComponent(new URL(connectionString).password) || null;
  } catch {
    return null;
  }
}

async function main() {
  loadApiEnv();

  const password = process.env.APP_DB_PASSWORD?.trim();
  if (!password) {
    throw new Error("APP_DB_PASSWORD is required. See apps/api/.env.example.");
  }
  assertAppDbPasswordAllowed(password);

  const role = resolveAppDbRole();
  if (role === "postgres") {
    throw new Error(
      "Refusing to rotate the password for the postgres owner/superuser role. Set APP_DB_ROLE to the least-privilege runtime role (default chainmcp_app).",
    );
  }
  const client = createMigrationClient(resolveMigrationDatabaseUrl());

  try {
    console.log(`Connecting to rotate password for role ${role}...`);
    await client.connect();
    await applyRolePassword(client, role, password);
    console.log(`Updated password for role ${role}.`);
  } finally {
    await client.end().catch(() => {});
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl && urlPassword(databaseUrl) !== password) {
    console.warn(
      "Warning: DATABASE_URL embeds a different password than APP_DB_PASSWORD. " +
        "Update the runtime DATABASE_URL to match, or the API will fail to authenticate.",
    );
  }
}

main().catch((error) => {
  console.error(
    `Failed to rotate the database role password: ${
      error instanceof Error ? error.message : String(error)
    }`,
  );
  process.exitCode = 1;
});
