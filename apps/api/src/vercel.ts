import type { IncomingMessage, ServerResponse } from "node:http";

import type { FastifyInstance } from "fastify";

import { buildApp } from "./app.js";
import {
  createSupabaseAuthenticator,
  createUnconfiguredAuthenticator,
} from "./auth.js";
import { loadApiConfig } from "./config.js";
import { PostgresApiRepository } from "./db.js";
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
              supabaseAuth: supabaseConfigured
                ? "configured"
                : "not_configured",
            },
          };
        },
      });
      await app.ready();
      cachedApp = app;
      return app;
    })().catch((error: unknown) => {
      initPromise = undefined;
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
