import type { FastifyError, FastifyInstance } from "fastify";
import { hasZodFastifySchemaValidationErrors } from "fastify-type-provider-zod";

import { BundleExportError } from "../bundle-export.js";
import { RepositoryConflictError } from "../db.js";
import { getCorrelationId } from "./correlation.js";

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler(async (_request, reply) => {
    return reply.code(404).send({
      error: { code: "NOT_FOUND", message: "Route not found" },
    });
  });

  app.setErrorHandler(async (error: FastifyError, request, reply) => {
    if (error.code === "ORIGIN_FORBIDDEN") {
      return reply.code(403).send({
        error: { code: "ORIGIN_FORBIDDEN", message: "Origin is not allowed" },
      });
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      const firstIssue = error.validation[0];
      return reply.code(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: firstIssue?.message ?? "Invalid request payload",
          issues: error.validation.map((issue) => issue.params.issue),
        },
      });
    }
    if (error instanceof RepositoryConflictError) {
      return reply.code(409).send({
        error: { code: error.code, message: error.message },
      });
    }
    if (error instanceof BundleExportError) {
      return reply.code(409).send({
        error: { code: error.code, message: error.message },
      });
    }
    if (error.statusCode === 429) {
      return reply.code(429).send({
        error: { code: "RATE_LIMITED", message: error.message },
      });
    }
    if (
      error.code === "FST_ERR_CTP_BODY_TOO_LARGE" ||
      error.statusCode === 413
    ) {
      return reply.code(413).send({
        error: {
          code: "INVALID_REQUEST",
          message: "Request body exceeds maximum size",
        },
      });
    }
    if (
      error.code === "FST_ERR_CTP_INVALID_JSON_BODY" ||
      error.code === "FST_ERR_CTP_EMPTY_JSON_BODY" ||
      error.code === "FST_ERR_CTP_INVALID_MEDIA_TYPE"
    ) {
      return reply.code(400).send({
        error: {
          code: "INVALID_REQUEST",
          message: "Request body must be valid JSON",
        },
      });
    }

    request.log.error(
      {
        err: error,
        correlationId: request.correlationId ?? getCorrelationId(),
      },
      "chainmcp-api unhandled error",
    );
    return reply.code(500).send({
      error: {
        code: "INTERNAL_ERROR",
        message: "Internal server error",
      },
    });
  });
}
