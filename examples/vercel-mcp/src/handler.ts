import type { IncomingMessage, ServerResponse } from "node:http";

import { DynamicGateway } from "@chainmcp/gateway";
import {
  createBearerTokenVerifier,
  createMcpHttpHandler,
  type NodeMcpHttpHandler,
} from "@chainmcp/server";

import petstoreSpec from "../specs/petstore.json" with { type: "json" };

/** Tenant every published contract in this example is registered under. */
export const TENANT_ID = "tenant-petstore";

/** Path the handler serves on. Vercel mounts Node functions under `/api`. */
export const MCP_PATH = "/api/mcp";

const DEFAULT_UPSTREAM_BASE_URL = "https://petstore3.swagger.io/api/v3";
const DEFAULT_UPSTREAM_HOST = "petstore3.swagger.io";

export interface HandlerEnv {
  /** Bearer token(s) accepted on inbound requests, comma separated. */
  CHAINMCP_INBOUND_TOKEN?: string | undefined;
  /** Set to "true" to serve without inbound auth. Never enable in production. */
  CHAINMCP_ALLOW_ANONYMOUS?: string | undefined;
  /** Override the upstream base URL the compiled tools call. */
  PETSTORE_BASE_URL?: string | undefined;
}

function parseTokens(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

/**
 * Builds a fully configured handler from environment configuration.
 *
 * Everything that can be decided without a request is resolved here: the
 * contract is compiled and activated, the inbound verifier is constructed and
 * the HTTP policy is resolved (which fails closed on an unauthenticated setup).
 *
 * Each call returns an independent instance, so the caller is responsible for
 * reusing it between invocations and closing it on teardown.
 */
export async function buildHandler(
  env: HandlerEnv = process.env,
): Promise<NodeMcpHttpHandler> {
  const tokens = parseTokens(env.CHAINMCP_INBOUND_TOKEN);
  const allowAnonymous = env.CHAINMCP_ALLOW_ANONYMOUS === "true";

  if (tokens.length === 0 && !allowAnonymous) {
    throw new Error(
      "Refusing to start without inbound authentication: set CHAINMCP_INBOUND_TOKEN to the bearer token MCP clients must present, or CHAINMCP_ALLOW_ANONYMOUS=true to explicitly allow unauthenticated access.",
    );
  }

  const baseUrl = env.PETSTORE_BASE_URL?.trim() || DEFAULT_UPSTREAM_BASE_URL;
  const upstreamHost = (() => {
    try {
      return new URL(baseUrl).hostname.toLowerCase();
    } catch {
      throw new Error(
        `PETSTORE_BASE_URL is not a valid absolute URL: ${baseUrl}`,
      );
    }
  })();

  const gateway = new DynamicGateway();

  try {
    await gateway.publishContract({
      tenantId: TENANT_ID,
      contractName: "petstore",
      source: JSON.stringify(petstoreSpec),
      destinationPolicy: {
        baseUrl,
        // SSRF allowlist: the executor rejects any other host, including
        // redirects and DNS answers outside this set.
        allowedHosts: [upstreamHost || DEFAULT_UPSTREAM_HOST],
      },
    });
  } catch (error) {
    await gateway.close();
    throw error;
  }

  const verifier =
    tokens.length > 0
      ? createBearerTokenVerifier({
          tokens: Object.fromEntries(
            tokens.map((token) => [
              token,
              {
                tenantId: TENANT_ID,
                principalId: "mcp-caller",
                scopes: [],
              },
            ]),
          ),
        })
      : undefined;

  const handler = createMcpHttpHandler(
    gateway,
    {
      name: "chainmcp-vercel-petstore",
      version: "0.1.0",
      createContext: (request: { authInfo?: unknown }) => {
        const auth = request.authInfo as
          { extra?: Record<string, unknown>; clientId?: string } | undefined;
        const authTenant =
          typeof auth?.extra?.tenantId === "string"
            ? auth.extra.tenantId
            : undefined;

        return {
          requestId: `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          tenantId: authTenant ?? TENANT_ID,
          principal: {
            id: auth?.clientId ?? "anonymous",
            scopes: [],
          },
        };
      },
    },
    {
      path: MCP_PATH,
      ...(verifier !== undefined ? { verifier, requireAuth: true } : {}),
      allowUnauthenticatedHttp: allowAnonymous,
      authorizer: "none",
      authorizerType: "none",
      maxRequestBytes: 256 * 1024,
      // Serverless invocations are killed by the platform; keep the in-request
      // budget well inside the function's maxDuration.
      requestTimeoutMs: 20_000,
    },
  );

  return {
    handler: handler.handler,
    close: async () => {
      await handler.close();
      await gateway.close();
    },
  };
}

/**
 * Lazily builds the handler once per function instance and reuses it across
 * invocations. A failed build is not cached, so a later cold invocation can
 * recover after a configuration fix.
 */
export function createSingletonHandler(
  env: HandlerEnv = process.env,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  let pending: Promise<NodeMcpHttpHandler> | undefined;

  return async (req, res) => {
    if (!pending) {
      pending = buildHandler(env).catch((error: unknown) => {
        pending = undefined;
        throw error;
      });
    }

    try {
      const handler = await pending;
      await handler.handler(req, res);
    } catch (error) {
      if (!res.headersSent) {
        res.statusCode = 503;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            error: {
              code: -32000,
              message: `Service Unavailable: ${
                error instanceof Error
                  ? error.message
                  : "handler failed to start"
              }`,
            },
            id: null,
          }),
        );
        return;
      }
      res.end();
    }
  };
}
