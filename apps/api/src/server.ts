import { buildApp } from "./app.js";
import {
  createSupabaseAuthenticator,
  createUnconfiguredAuthenticator,
} from "./auth.js";
import { loadApiConfig } from "./config.js";
import { PostgresApiRepository } from "./db.js";
import { pingRedisUrl } from "./readiness.js";

const host = process.env.HOST?.trim() || "127.0.0.1";
const port = Number(process.env.PORT || "4000");

const config = loadApiConfig();
const repository = new PostgresApiRepository(config);
const supabaseConfigured = Boolean(
  config.supabaseUrl || config.supabaseJwksUri,
);
const authenticator = supabaseConfigured
  ? createSupabaseAuthenticator(config)
  : createUnconfiguredAuthenticator();

if (!supabaseConfigured) {
  console.warn(
    "chainmcp-api: SUPABASE_URL / SUPABASE_JWKS_URI not set; protected routes will fail closed with 401.",
  );
}

const app = await buildApp({
  repository,
  authenticator,
  allowedOrigins: config.allowedOrigins,
  trustProxy: config.trustProxy,
  generatorVersion: config.generatorVersion,
  maxBodyBytes: config.maxBodyBytes,
  enableApiDocs: config.enableApiDocs,
  logger: {
    redact: ["req.headers.authorization", "req.headers.cookie"],
  },
  healthCheck: async () => {
    const dbOk = await repository.ping();
    const redisStatus = config.redisUrl
      ? (await pingRedisUrl(config.redisUrl))
        ? "ok"
        : "error"
      : "not_configured";
    const ok = dbOk && redisStatus !== "error";
    return {
      ok,
      checks: {
        database: dbOk ? "ok" : "error",
        redis: redisStatus,
        supabaseAuth: supabaseConfigured ? "configured" : "not_configured",
      },
    };
  },
});

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, "shutting down chainmcp-api");
  try {
    await app.close();
  } finally {
    await repository.close();
    process.exit(0);
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void shutdown(signal);
  });
}

await app.listen({ host, port });
app.log.info(
  {
    supabaseAuth: supabaseConfigured ? "configured" : "not_configured",
    redis: config.redisUrl ? "configured" : "not_configured",
    corsOrigins: config.allowedOrigins.length,
  },
  "chainmcp-api ready",
);
