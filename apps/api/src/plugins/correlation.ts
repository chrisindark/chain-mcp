import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

import type { FastifyInstance } from "fastify";

export const CORRELATION_ID_HEADER = "X-Correlation-ID";
export const REQUEST_ID_HEADER = "X-Request-ID";
export const SAFE_CORRELATION_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export interface RequestCorrelationContext {
  readonly requestId: string;
  readonly correlationId: string;
}

export const correlationStorage = new AsyncLocalStorage<
  RequestCorrelationContext | undefined
>();

export function getCorrelationId(): string | undefined {
  return correlationStorage.getStore()?.correlationId;
}

export function getRequestId(): string | undefined {
  return correlationStorage.getStore()?.requestId;
}

declare module "fastify" {
  interface FastifyRequest {
    correlationId: string | undefined;
  }
}

export function readHeader(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readSafeHeader(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined {
  const value = readHeader(headers, name);
  return value && SAFE_CORRELATION_ID_RE.test(value) ? value : undefined;
}

/**
 * Resolves the request id used by Fastify (`request.id` / pino `reqId`).
 * An incoming valid `X-Request-ID` is reused; otherwise a UUID is generated.
 */
export function resolveRequestId(headers: IncomingHttpHeaders): string {
  return readSafeHeader(headers, "x-request-id") ?? randomUUID();
}

/**
 * Resolves the correlation id for a request. A valid incoming
 * `X-Correlation-ID` wins, then `X-Request-ID`, then the request id; invalid
 * or absent values fall back to a generated UUID.
 */
export function resolveCorrelationId(
  headers: IncomingHttpHeaders,
  fallbackRequestId?: string,
): string {
  return (
    readSafeHeader(headers, "x-correlation-id") ??
    readSafeHeader(headers, "x-request-id") ??
    fallbackRequestId ??
    randomUUID()
  );
}

/**
 * Fastify `genReqId` hook: adopts a valid incoming `X-Request-ID` or generates
 * a UUID so request logs, the response header, and `request.id` agree.
 */
export function genReqId(request: {
  readonly headers: IncomingHttpHeaders;
}): string {
  return resolveRequestId(request.headers);
}

/**
 * Registers correlation id propagation: binds request/response ids, exposes
 * them on `request.correlationId`, seeds AsyncLocalStorage, and guarantees
 * both `X-Correlation-ID` and `X-Request-ID` response headers (including error
 * and preflight responses).
 */
export function registerCorrelation(app: FastifyInstance): void {
  app.decorateRequest("correlationId", undefined);

  app.addHook("onRequest", (request, reply, done) => {
    const requestId =
      typeof request.id === "string" && request.id.length > 0
        ? request.id
        : resolveRequestId(request.headers);
    const correlationId = resolveCorrelationId(request.headers, requestId);
    request.correlationId = correlationId;
    reply.header(CORRELATION_ID_HEADER, correlationId);
    reply.header(REQUEST_ID_HEADER, requestId);
    if (typeof request.log.child === "function") {
      request.log = request.log.child({ correlationId });
    }
    correlationStorage.run({ requestId, correlationId }, done);
  });

  app.addHook("onSend", async (request, reply, payload) => {
    const requestId =
      typeof request.id === "string" && request.id.length > 0
        ? request.id
        : resolveRequestId(request.headers);
    const correlationId =
      request.correlationId ?? resolveCorrelationId(request.headers, requestId);
    if (!reply.hasHeader(CORRELATION_ID_HEADER)) {
      reply.header(CORRELATION_ID_HEADER, correlationId);
    }
    if (!reply.hasHeader(REQUEST_ID_HEADER)) {
      reply.header(REQUEST_ID_HEADER, requestId);
    }
    return payload;
  });
}
