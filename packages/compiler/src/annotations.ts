import type { ToolAnnotations } from "@chainmcp/core";
import type { HttpMethod } from "./types.js";

/**
 * Derives standard MCP tool annotations from an operation's HTTP method.
 *
 * GET/HEAD are read-only and idempotent; PUT is idempotent; DELETE is
 * destructive and idempotent; POST and PATCH are neither read-only nor
 * idempotent. Only DELETE is classified as destructive.
 */
export function deriveToolAnnotations(method: HttpMethod): ToolAnnotations {
  const normalized = method.toLowerCase();
  const readOnlyHint = normalized === "get" || normalized === "head";
  return {
    readOnlyHint,
    destructiveHint: normalized === "delete",
    idempotentHint:
      readOnlyHint || normalized === "put" || normalized === "delete",
  };
}
