import type { FastifyInstance } from "fastify";

import type { ApiRepository, AuditEventInput } from "../types.js";
import { CORRELATION_ID_HEADER, REQUEST_ID_HEADER } from "./correlation.js";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function headerString(
  value: string | string[] | undefined,
): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value[0];
  }
  return undefined;
}

/**
 * Registers a fail-open audit trail hook for authenticated mutating requests.
 * Persists via `repository.recordAuditEvent` before the response is sent so
 * serverless invocations cannot be frozen before the audit write completes.
 */
export function registerAuditHook(
  app: FastifyInstance,
  repository: ApiRepository,
): void {
  app.addHook("onSend", async (request, reply, payload) => {
    if (!MUTATING_METHODS.has(request.method.toUpperCase())) {
      return payload;
    }
    const userId = request.user?.id;
    if (!userId) {
      return payload;
    }

    const event: AuditEventInput = {
      userId,
      tenantId: request.tenant?.id,
      method: request.method.toUpperCase(),
      path: request.routeOptions?.url ?? request.url.split("?")[0] ?? "/",
      statusCode: reply.statusCode,
      requestId:
        (typeof request.id === "string" ? request.id : undefined) ??
        headerString(request.headers[REQUEST_ID_HEADER.toLowerCase()]),
      correlationId:
        (typeof (request as { correlationId?: unknown }).correlationId ===
        "string"
          ? (request as { correlationId?: string }).correlationId
          : undefined) ??
        headerString(request.headers[CORRELATION_ID_HEADER.toLowerCase()]),
    };

    request.log.info({ audit: true, ...event }, "audit.mutation");

    if (typeof repository.recordAuditEvent === "function") {
      try {
        await repository.recordAuditEvent(event);
      } catch (error) {
        request.log.warn(
          { err: error, audit: true },
          "failed to persist audit event (fail-open)",
        );
      }
    }
    return payload;
  });
}
