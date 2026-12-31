import type { ApiConfig } from "./types.js";

const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_APP_DB_PASSWORD = "chainmcp_app";
export const DEFAULT_APP_DB_ROLE = "chainmcp_app";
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

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  name: string,
  max: number,
): number {
  if (raw === undefined || raw.trim().length === 0) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}`);
  }
  return value;
}

function parseOptionalBoolean(raw: string | undefined): boolean | undefined {
  const normalized = raw?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new Error(`Expected boolean value (true/false), received '${raw}'`);
}

function parseOrigins(raw: string | undefined): readonly string[] {
  if (!raw || raw.trim().length === 0) {
    return [];
  }
  const origins: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed === "*") {
      throw new Error(
        "ALLOWED_ORIGINS cannot contain wildcard '*' for authenticated control-plane routes",
      );
    }
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error(`Invalid origin protocol in ALLOWED_ORIGINS: ${trimmed}`);
    }
    origins.push(parsed.origin);
  }
  return origins;
}

export function isProductionEnv(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const vercel = env.VERCEL?.trim().toLowerCase();
  return (
    nodeEnv === "production" ||
    vercel === "1" ||
    vercel === "true" ||
    vercel === "yes"
  );
}

function usesDefaultAppDbPassword(connectionString: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    return false;
  }
  if (!parsed.password) return false;
  try {
    return decodeURIComponent(parsed.password) === DEFAULT_APP_DB_PASSWORD;
  } catch {
    return parsed.password === DEFAULT_APP_DB_PASSWORD;
  }
}

export function stripSslQueryParams(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    for (const key of [...url.searchParams.keys()]) {
      if (SSL_QUERY_PARAMS.has(key.toLowerCase())) {
        url.searchParams.delete(key);
      }
    }
    return url.toString();
  } catch {
    return connectionString;
  }
}

export function inferDatabaseSsl(
  connectionString: string,
  explicit?: boolean,
): boolean {
  if (explicit !== undefined) {
    return explicit;
  }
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

export function loadApiConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ApiConfig {
  const supabaseUrl = env.SUPABASE_URL?.trim() || undefined;
  const supabaseJwksUri = env.SUPABASE_JWKS_URI?.trim() || undefined;
  const supabaseJwtIssuer = env.SUPABASE_JWT_ISSUER?.trim() || undefined;
  const supabaseJwtAudience =
    env.SUPABASE_JWT_AUDIENCE?.trim() || "authenticated";
  const production = isProductionEnv(env);
  const explicitDatabaseUrl = env.DATABASE_URL?.trim() || undefined;
  const directUrl = env.DIRECT_URL?.trim() || undefined;
  if (production && !explicitDatabaseUrl) {
    throw new Error(
      "DATABASE_URL is required in production. DIRECT_URL is reserved for migrations so runtime traffic uses the least-privilege chainmcp_app role.",
    );
  }
  const databaseUrl = explicitDatabaseUrl ?? directUrl;
  const redisUrl = env.REDIS_URL?.trim() || undefined;
  const databaseSsl = parseOptionalBoolean(env.DATABASE_SSL);
  const databaseSslRejectUnauthorized =
    parseOptionalBoolean(env.DATABASE_SSL_REJECT_UNAUTHORIZED) ?? true;
  const databaseSslRootCert = env.DATABASE_SSL_ROOT_CERT?.trim() || undefined;
  const databasePoolMax = parsePositiveInt(
    env.DATABASE_POOL_MAX,
    2,
    "DATABASE_POOL_MAX",
    20,
  );
  const databaseConnectionTimeoutMs = parsePositiveInt(
    env.DATABASE_CONNECTION_TIMEOUT_MS,
    8_000,
    "DATABASE_CONNECTION_TIMEOUT_MS",
    60_000,
  );
  const databaseIdleTimeoutMs = parsePositiveInt(
    env.DATABASE_IDLE_TIMEOUT_MS,
    10_000,
    "DATABASE_IDLE_TIMEOUT_MS",
    300_000,
  );
  const allowedOrigins = parseOrigins(env.ALLOWED_ORIGINS);
  const isVercel = (() => {
    const normalized = env.VERCEL?.trim().toLowerCase();
    return normalized === "1" || normalized === "true" || normalized === "yes";
  })();
  const trustProxy = parseOptionalBoolean(env.TRUST_PROXY) ?? isVercel;
  const generatorVersion = env.CHAINMCP_GENERATOR_VERSION?.trim() || undefined;
  const projectName = env.PROJECT_NAME?.trim() || "chain-mcp";
  const version = env.VERSION?.trim() || "0.2.0";
  const appDbRole = (() => {
    const candidate = env.APP_DB_ROLE?.trim() || DEFAULT_APP_DB_ROLE;
    if (!ROLE_PATTERN.test(candidate)) {
      throw new Error(
        "APP_DB_ROLE must be a simple PostgreSQL identifier of at most 63 characters",
      );
    }
    return candidate;
  })();
  const enableApiDocs =
    env.ENABLE_API_DOCS === "true" ||
    (env.ENABLE_API_DOCS !== "false" && !production);

  if (production && databaseUrl && usesDefaultAppDbPassword(databaseUrl)) {
    throw new Error(
      `Insecure production configuration: DATABASE_URL uses the public default password for \`${appDbRole}\`. ` +
        "Run `pnpm --filter @chainmcp/api db:set-role-password` with a strong APP_DB_PASSWORD, then update DATABASE_URL to match.",
    );
  }

  if (!supabaseUrl && supabaseJwksUri && !supabaseJwtIssuer) {
    throw new Error(
      "SUPABASE_JWT_ISSUER is required when SUPABASE_JWKS_URI is set without SUPABASE_URL, so token issuer validation cannot be skipped.",
    );
  }
  if (production && !supabaseUrl && !supabaseJwksUri) {
    throw new Error(
      "Production requires SUPABASE_URL or (SUPABASE_JWKS_URI plus SUPABASE_JWT_ISSUER) for inbound Supabase JWT verification.",
    );
  }

  return {
    supabaseUrl,
    supabaseJwksUri,
    supabaseJwtIssuer,
    supabaseJwtAudience,
    databaseUrl,
    redisUrl,
    databaseSsl,
    databaseSslRejectUnauthorized,
    databaseSslRootCert,
    databasePoolMax,
    databaseConnectionTimeoutMs,
    databaseIdleTimeoutMs,
    allowedOrigins,
    trustProxy,
    generatorVersion,
    maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
    enableApiDocs,
    projectName,
    version,
    appDbRole,
  };
}
