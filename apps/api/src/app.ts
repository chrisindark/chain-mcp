import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, {
  type FastifyInstance,
  type FastifyServerOptions,
} from "fastify";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";

import type { RequestAuthenticator } from "./auth.js";
import { createRequireAuth } from "./plugins/auth.js";
import { registerAuditHook } from "./plugins/audit.js";
import {
  CORRELATION_ID_HEADER,
  REQUEST_ID_HEADER,
  genReqId,
  registerCorrelation,
} from "./plugins/correlation.js";
import { registerErrorHandlers } from "./plugins/errors.js";
import { registerBundleRoutes } from "./routes/bundles.js";
import { registerContractRoutes } from "./routes/contracts.js";
import { registerHealthRoutes, type HealthCheckFn } from "./routes/health.js";
import { registerMeRoutes } from "./routes/me.js";
import { registerMetricsRoute } from "./routes/metrics.js";
import { registerTenantRoutes } from "./routes/tenants.js";
import type { ApiRepository } from "./types.js";

const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_RATE_LIMIT_MAX = 120;

export interface BuildAppDependencies {
  readonly repository: ApiRepository;
  readonly authenticator: RequestAuthenticator;
  readonly allowedOrigins?: readonly string[] | undefined;
  readonly trustProxy?: boolean | undefined;
  readonly generatorVersion?: string | undefined;
  readonly projectName?: string | undefined;
  readonly version?: string | undefined;
  readonly maxBodyBytes?: number | undefined;
  readonly enableApiDocs?: boolean | undefined;
  readonly rateLimitMax?: number | false | undefined;
  readonly healthCheck?: HealthCheckFn | undefined;
  readonly logger?: FastifyServerOptions["logger"] | undefined;
}

export async function buildApp(
  deps: BuildAppDependencies,
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.logger ?? false,
    bodyLimit: deps.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
    trustProxy: deps.trustProxy ?? false,
    genReqId,
    requestIdHeader: false,
    routerOptions: {
      ignoreTrailingSlash: true,
    },
  });

  registerCorrelation(app);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorateRequest("user", undefined);
  app.decorateRequest("tenant", undefined);

  const enableApiDocs = deps.enableApiDocs ?? false;
  await app.register(helmet, {
    contentSecurityPolicy: enableApiDocs
      ? {
          directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'unsafe-inline'"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", "data:"],
          },
        }
      : {
          directives: {
            defaultSrc: ["'none'"],
            frameAncestors: ["'none'"],
          },
        },
  });

  const allowedOriginSet = new Set(deps.allowedOrigins ?? []);
  await app.register(cors, {
    origin(origin, callback) {
      if (!origin) {
        callback(null, false);
        return;
      }
      if (allowedOriginSet.has(origin)) {
        callback(null, true);
        return;
      }
      const forbidden = Object.assign(new Error("Origin is not allowed"), {
        statusCode: 403,
        code: "ORIGIN_FORBIDDEN",
      });
      callback(forbidden, false);
    },
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Authorization",
      "Content-Type",
      CORRELATION_ID_HEADER,
      REQUEST_ID_HEADER,
    ],
    exposedHeaders: [
      "Content-Disposition",
      CORRELATION_ID_HEADER,
      REQUEST_ID_HEADER,
    ],
    maxAge: 600,
    optionsSuccessStatus: 204,
  });

  if (deps.rateLimitMax !== false) {
    await app.register(rateLimit, {
      max: deps.rateLimitMax ?? DEFAULT_RATE_LIMIT_MAX,
      timeWindow: "1 minute",
      errorResponseBuilder(_request, context) {
        return {
          statusCode: 429,
          error: {
            code: "RATE_LIMITED",
            message: `Rate limit exceeded, retry in ${context.after}`,
          },
        };
      },
    });
  }

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: `${deps.projectName ?? "chain-mcp"} Control-Plane API`,
        version: deps.version ?? deps.generatorVersion ?? "0.2.0",
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "JWT",
          },
        },
      },
    },
    transform: jsonSchemaTransform,
  });

  if (enableApiDocs) {
    await app.register(swaggerUi, {
      routePrefix: "/docs",
    });
  }

  app.addHook("onSend", async (_request, reply, payload) => {
    if (!reply.hasHeader("Cache-Control")) {
      reply.header("Cache-Control", "no-store");
    }
    return payload;
  });

  registerErrorHandlers(app);
  registerMetricsRoute(app);

  // Public routes
  await app.register(
    async (publicScope) => {
      await registerHealthRoutes(publicScope, deps.healthCheck);
    },
    { prefix: "/api/v1" },
  );

  // Authenticated routes: onRequest runs after routing and before body parsing,
  // so anonymous requests are rejected with 401 before buffering/parsing JSON.
  await app.register(
    async (authScope) => {
      authScope.addHook("onRequest", createRequireAuth(deps.authenticator));
      registerAuditHook(authScope, deps.repository);
      await registerMeRoutes(authScope);
      await registerTenantRoutes(authScope, { repository: deps.repository });
      await authScope.register(async (contractScope) => {
        await registerContractRoutes(contractScope, {
          repository: deps.repository,
        });
      });
      await authScope.register(async (bundleScope) => {
        await registerBundleRoutes(bundleScope, {
          repository: deps.repository,
          generatorVersion: deps.generatorVersion,
        });
      });
    },
    { prefix: "/api/v1" },
  );

  return app;
}
