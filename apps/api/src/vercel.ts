import type { IncomingMessage, ServerResponse } from "node:http";

import type { FastifyInstance } from "fastify";

import { buildApp } from "./app.js";
import {
  createSupabaseAuthenticator,
  createUnconfiguredAuthenticator,
} from "./auth.js";
import { loadApiConfig } from "./config.js";
import { PostgresApiRepository } from "./db.js";
import { API_LOGGER_OPTIONS, writeStructuredError } from "./logger.js";
import { pingRedisUrl } from "./readiness.js";

export type VercelNodeHandler = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<void>;

let cachedApp: FastifyInstance | undefined;
let initPromise: Promise<FastifyInstance> | undefined;

async function getApp(): Promise<FastifyInstance> {
  if (cachedApp) {
    return cachedApp;
  }
  if (!initPromise) {
    initPromise = (async () => {
      const config = loadApiConfig();
      const repository = new PostgresApiRepository(config);
      const supabaseConfigured = Boolean(
        config.supabaseUrl || config.supabaseJwksUri,
      );
      const authenticator = supabaseConfigured
        ? createSupabaseAuthenticator(config)
        : createUnconfiguredAuthenticator();
      const app = await buildApp({
        repository,
        authenticator,
        allowedOrigins: config.allowedOrigins,
        trustProxy: config.trustProxy,
        generatorVersion: config.generatorVersion,
        projectName: config.projectName,
        version: config.version,
        maxBodyBytes: config.maxBodyBytes,
        enableApiDocs: config.enableApiDocs,
        logger: API_LOGGER_OPTIONS,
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
              supabaseAuth: supabaseConfigured
                ? "configured"
                : "not_configured",
            },
          };
        },
      });
      await app.ready();
      if (!supabaseConfigured) {
        app.log.warn(
          "chainmcp-api: SUPABASE_URL / SUPABASE_JWKS_URI not set; protected routes will fail closed with 401.",
        );
      }
      cachedApp = app;
      return app;
    })().catch((error: unknown) => {
      initPromise = undefined;
      writeStructuredError("chainmcp-api initialization failed", error);
      throw error;
    });
  }
  return await initPromise;
}

export function createVercelHandler(): VercelNodeHandler {
  return async (req, res) => {
    const app = await getApp();
    await new Promise<void>((resolve) => {
      res.once("close", resolve);
      res.once("finish", resolve);
      app.server.emit("request", req, res);
    });
  };
}
