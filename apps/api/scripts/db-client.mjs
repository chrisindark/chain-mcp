import fs from "node:fs";
import path from "node:path";
import pg from "pg";

import { API_ROOT, loadApiEnv } from "./env.mjs";

export { API_ROOT, loadApiEnv };
export const MIGRATIONS_DIR = path.join(API_ROOT, "migrations");
export const DEFAULT_APP_DB_ROLE = "chainmcp_app";
export const DEFAULT_APP_DB_PASSWORD = "chainmcp_app";
const ROLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

const SSL_QUERY_PARAMS = new Set([
  "ssl",
  "sslcert",
  "sslcrl",
  "sslkey",
  "sslmode",
  "sslnegotiation",
  "sslrootcert",
  "uselibpqcompat",
]);

export function resolveAppDbRole() {
  loadApiEnv();
  const role = process.env.APP_DB_ROLE?.trim() || DEFAULT_APP_DB_ROLE;
  if (!ROLE_PATTERN.test(role)) {
    throw new Error(
      "APP_DB_ROLE must be a simple PostgreSQL identifier of at most 63 characters.",
    );
  }
  return role;
}

export function isProductionRuntime(env = process.env) {
  return (
    env.NODE_ENV?.trim().toLowerCase() === "production" ||
    env.VERCEL?.trim().toLowerCase() === "1" ||
    env.VERCEL?.trim().toLowerCase() === "true" ||
    env.VERCEL?.trim().toLowerCase() === "yes"
  );
}

export function assertAppDbPasswordAllowed(password, env = process.env) {
  if (typeof password !== "string" || password.trim().length === 0) {
    throw new Error("APP_DB_PASSWORD must not be empty.");
  }
  if (isProductionRuntime(env) && password === DEFAULT_APP_DB_PASSWORD) {
    throw new Error(
      "Refusing to use the default chainmcp_app password in production. Set a strong APP_DB_PASSWORD.",
    );
  }
}

/**
 * Removes PostgreSQL SSL parameters from the connection string so the explicit
 * `ssl` object passed to node-postgres is not overwritten by `sslmode` parsing.
 */
export function stripSslQueryParams(connectionString) {
  try {
    const url = new URL(connectionString);
    const keys = [...url.searchParams.keys()];
    for (const key of keys) {
      if (SSL_QUERY_PARAMS.has(key.toLowerCase())) {
        url.searchParams.delete(key);
      }
    }
    return url.toString();
  } catch {
    return connectionString;
  }
}

export function resolveMigrationDatabaseUrl() {
  loadApiEnv();
  const url =
    process.env.MIGRATION_DATABASE_URL?.trim() ||
    process.env.DIRECT_URL?.trim() ||
    process.env.DATABASE_URL?.trim();

  if (!url) {
    throw new Error(
      "Missing database connection string. Set MIGRATION_DATABASE_URL, DIRECT_URL, or DATABASE_URL (in env or matching apps/api/.env.* file).",
    );
  }
  const parsed = new URL(url);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("Database URL must use postgres:// or postgresql://.");
  }
  return url;
}

function shouldUseSsl(connectionString) {
  const explicit = process.env.DATABASE_SSL?.trim().toLowerCase();
  if (explicit === "true" || explicit === "1") return true;
  if (explicit === "false" || explicit === "0") return false;

  try {
    const parsed = new URL(connectionString);
    const sslMode = parsed.searchParams.get("sslmode")?.toLowerCase();
    if (sslMode === "disable") return false;
    if (
      sslMode === "require" ||
      sslMode === "verify-full" ||
      sslMode === "verify-ca"
    ) {
      return true;
    }

    const host = parsed.hostname.toLowerCase();
    const isLocalOrDockerHost =
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "postgres" ||
      host.endsWith(".orb.local") ||
      host.endsWith(".internal");

    return !isLocalOrDockerHost;
  } catch {
    return false;
  }
}

export function resolveDatabaseSsl(connectionString) {
  if (!shouldUseSsl(connectionString)) {
    return false;
  }
  const rootCert = process.env.DATABASE_SSL_ROOT_CERT?.trim();
  if (rootCert) {
    return {
      rejectUnauthorized: true,
      ca: rootCert.includes("BEGIN CERTIFICATE")
        ? rootCert
        : fs.readFileSync(path.resolve(rootCert)),
    };
  }
  const rejectUnauthorized =
    process.env.DATABASE_SSL_REJECT_UNAUTHORIZED?.trim().toLowerCase() !==
    "false";
  return { rejectUnauthorized };
}

export async function applyRolePassword(client, role, password) {
  const { rows } = await client.query(
    "SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', $1::text, $2::text) AS sql",
    [role, password],
  );
  await client.query(rows[0].sql);
}

export function createMigrationClient(
  connectionString = resolveMigrationDatabaseUrl(),
) {
  const timeoutRaw = Number(process.env.DATABASE_CONNECTION_TIMEOUT_MS || "");
  const connectionTimeoutMillis =
    Number.isInteger(timeoutRaw) && timeoutRaw >= 500 ? timeoutRaw : 15_000;

  return new pg.Client({
    connectionString: stripSslQueryParams(connectionString),
    ssl: resolveDatabaseSsl(connectionString),
    application_name: "chainmcp-migrator",
    connectionTimeoutMillis,
  });
}

export function listMigrationFiles() {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    return [];
  }
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+.*\.sql$/i.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

const MIGRATION_ARGS_USAGE =
  "Usage: migrate.mjs [--status] [--to=<migration-number-or-filename>]";

/**
 * Parses migrate.mjs CLI arguments (`--status`, `--to=<target>`, `--to <target>`).
 * Rejects unknown flags so a typo can never fall through to running all migrations.
 */
export function parseMigrationArgs(args = []) {
  let statusOnly = false;
  let target = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") {
      continue;
    } else if (arg === "--status") {
      statusOnly = true;
    } else if (arg === "--to") {
      const value = args[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(
          `--to requires a migration target. ${MIGRATION_ARGS_USAGE}`,
        );
      }
      target = value;
      i += 1;
    } else if (arg.startsWith("--to=")) {
      const value = arg.slice("--to=".length).trim();
      if (!value) {
        throw new Error(
          `--to requires a migration target. ${MIGRATION_ARGS_USAGE}`,
        );
      }
      target = value;
    } else if (arg.startsWith("-")) {
      throw new Error(
        `Unknown migration option "${arg}". ${MIGRATION_ARGS_USAGE}`,
      );
    } else {
      throw new Error(
        `Unexpected argument "${arg}". Did you mean --to=${arg}? ${MIGRATION_ARGS_USAGE}`,
      );
    }
  }

  if (statusOnly && target) {
    throw new Error(
      `--to cannot be combined with --status. ${MIGRATION_ARGS_USAGE}`,
    );
  }

  return { statusOnly, target };
}

/**
 * Resolves a `--to` target (e.g. `1`, `0001`, `0001_initial`, or
 * `0001_initial_chain_mcp.sql`) to exactly one migration file.
 */
export function resolveMigrationTarget(files, target) {
  const raw = String(target ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.sql$/, "");
  if (!raw) {
    throw new Error(
      "Migration target must not be empty. Pass a numeric prefix (e.g. --to=0001) or full filename.",
    );
  }

  const exact = files.filter(
    (file) => file.toLowerCase().replace(/\.sql$/, "") === raw,
  );
  if (exact.length === 1) {
    return exact[0];
  }

  let needle = raw;
  let matches = files.filter((file) =>
    file
      .toLowerCase()
      .replace(/\.sql$/, "")
      .startsWith(needle),
  );
  if (matches.length === 0 && /^\d+$/.test(raw)) {
    needle = raw.padStart(4, "0");
    matches = files.filter((file) =>
      file
        .toLowerCase()
        .replace(/\.sql$/, "")
        .startsWith(needle),
    );
  }

  if (matches.length === 0) {
    throw new Error(
      `Migration target "${target}" not found: no migration starts with "${needle}". Run "pnpm db:status" to list migrations.`,
    );
  }
  if (matches.length > 1) {
    throw new Error(
      `Migration target "${target}" is ambiguous; matches: ${matches.join(", ")}. Pass a more specific prefix or full filename.`,
    );
  }
  return matches[0];
}

export function selectMigrationsUpTo(files, target) {
  const targetFile = resolveMigrationTarget(files, target);
  return files.slice(0, files.indexOf(targetFile) + 1);
}
