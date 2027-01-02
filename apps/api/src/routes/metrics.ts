import { timingSafeEqual } from "node:crypto";

import type { FastifyInstance } from "fastify";
import { Registry, collectDefaultMetrics } from "prom-client";

import { isProductionEnv } from "../config.js";

const registry = new Registry();
collectDefaultMetrics({ register: registry });

function tokenMatches(headerValue: string | undefined, token: string): boolean {
  const presented = Buffer.from(headerValue ?? "");
  const expected = Buffer.from(`Bearer ${token}`);
  if (presented.length !== expected.length) return false;
  return timingSafeEqual(presented, expected);
}

export function registerMetricsRoute(app: FastifyInstance): void {
  if (process.env.METRICS_ENABLED === "false") {
    return;
  }

  const metricsToken = process.env.METRICS_AUTH_TOKEN?.trim();
  const isProd = isProductionEnv(process.env);

  app.get(
    "/metrics",
    {
      config: { rateLimit: false },
      schema: { hide: true },
    },
    async (request, reply) => {
      if (metricsToken) {
        if (!tokenMatches(request.headers.authorization, metricsToken)) {
          return reply.code(401).send({ error: "Unauthorized" });
        }
      } else if (isProd && process.env.METRICS_PUBLIC !== "true") {
        return reply.code(404).send({ error: "Metrics disabled" });
      }
      reply.header("content-type", registry.contentType);
      return reply.send(await registry.metrics());
    },
  );
}
