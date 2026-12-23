import { timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { type AddressInfo, isIP } from "node:net";

import { RuntimeError, type Logger, type ToolContext } from "@chainmcp/core";
import { normalizeHostname } from "@chainmcp/executor";
import {
  createMcpHttpHandler,
  type AuthInfo,
  type InboundAuthVerifier,
  type McpServerOptions,
  type NodeMcpHttpHandler,
} from "@chainmcp/server";

import { createDeclarativeAdmin, DeclarativeAdmin } from "./api.js";
import {
  DeclarativeAdminError,
  DEFAULT_DECLARATIVE_ADMIN_PORT,
  MAX_DECLARATIVE_ADMIN_REQUEST_BYTES,
  type DeclarativeAdminErrorCode,
  type DeclarativeAdminOptions,
} from "./types.js";

const DEFAULT_HOST = "127.0.0.1";
const LOOPBACK_HOSTS: readonly string[] = ["localhost", "127.0.0.1", "::1"];
const MAX_REQUEST_BYTES_LIMIT = 10 * 1_048_576;

/** Headers the admin surface owns; a client cannot supply them. */
const UNSAFE_REQUEST_HEADERS = new Set([
  "connection",
  "content-length",
  "host",
  "transfer-encoding",
]);

export interface DeclarativeAdminServerMcpToken {
  readonly token: string;
  readonly tokenId: string;
  readonly tenants: readonly string[] | "*";
  readonly scopes?: readonly string[] | undefined;
}

export interface DeclarativeAdminServerMcpOptions {
  readonly enabled?: boolean | undefined;
  /** Mount path for bundle MCP endpoints. Defaults to `/mcp`. */
  readonly mountPath?: string | undefined;
  /** Bearer tokens allowed to connect to bundle endpoints. Defaults to admin tokens. */
  readonly tokens?: readonly DeclarativeAdminServerMcpToken[] | undefined;
}

export interface DeclarativeAdminServerOptions {
  /** A configured admin handler, or options to build one. */
  readonly admin: DeclarativeAdmin | DeclarativeAdminOptions;
  /** Bind address. Defaults to loopback. */
  readonly host?: string;
  /** Port. Defaults to 3341; use 0 for an ephemeral port in tests. */
  readonly port?: number;
  /**
   * Permit a non-loopback bind. Defaults to false. The admin plane exposes
   * revision history and publication, so it must sit behind an authenticating
   * proxy when bound beyond loopback.
   */
  readonly allowRemote?: boolean;
  /** Node request-body cap in bytes. Default 1 MiB; maximum 10 MiB. */
  readonly maxRequestBytes?: number;
  /** Aborts shutdown when triggered. */
  readonly signal?: AbortSignal;
  readonly logger?: Logger;
  /** Mounts bundle-scoped MCP endpoints at `/mcp/{tenant}/{bundleId}`. */
  readonly mcp?: boolean | DeclarativeAdminServerMcpOptions | undefined;
}

export interface RunningDeclarativeAdminServer {
  readonly url: string;
  readonly host: string;
  readonly port: number;
  readonly mcpPath?: string | undefined;
  close(): Promise<void>;
}

/**
 * Starts the admin surface on a Node HTTP server.
 *
 * The transport adds two defenses the platform cannot: a Host allowlist (DNS
 * rebinding) and a same-origin check when a browser sends `Origin`/`Sec-Fetch-Site`
 * (cross-site requests carrying an operator's token). Both apply before the
 * admin handler runs.
 */
export async function startDeclarativeAdminServer(
  options: DeclarativeAdminServerOptions,
): Promise<RunningDeclarativeAdminServer> {
  const admin =
    options.admin instanceof DeclarativeAdmin
      ? options.admin
      : createDeclarativeAdmin(options.admin);

  const bindHost = normalizeHostname(options.host ?? DEFAULT_HOST);
  const port = options.port ?? DEFAULT_DECLARATIVE_ADMIN_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new TypeError("port must be an integer between 0 and 65535");
  }

  const allowRemote = options.allowRemote ?? false;
  const bindsAllInterfaces = bindHost === "0.0.0.0" || bindHost === "::";
  if (!allowRemote && !isLoopbackHost(bindHost)) {
    throw new TypeError(
      `Refusing to bind the declarative admin surface to non-loopback host '${bindHost}' without allowRemote: true`,
    );
  }

  const maxRequestBytes =
    options.maxRequestBytes ?? MAX_DECLARATIVE_ADMIN_REQUEST_BYTES;
  if (
    !Number.isInteger(maxRequestBytes) ||
    maxRequestBytes < 1_024 ||
    maxRequestBytes > MAX_REQUEST_BYTES_LIMIT
  ) {
    throw new TypeError(
      `maxRequestBytes must be an integer between 1024 and ${MAX_REQUEST_BYTES_LIMIT}`,
    );
  }

  const allowedHosts = new Set<string>(
    bindsAllInterfaces ? [] : [bindHost, ...LOOPBACK_HOSTS],
  );

  const mcpConfig = normalizeMcpServerOptions(options.mcp, admin);
  const mcpHandlers = new Map<string, NodeMcpHttpHandler>();
  const mcpMountPath = mcpConfig?.mountPath;

  const resolveBundleHandler = (
    tenantId: string,
    bundleId: string,
  ): NodeMcpHttpHandler => {
    const cacheKey = `${tenantId}\u0000${bundleId}`;
    const cached = mcpHandlers.get(cacheKey);
    if (cached !== undefined) return cached;
    const runtime = admin.getBundleRuntime(tenantId, bundleId);
    if (mcpConfig === undefined) {
      throw new RuntimeError("CONFIG_INVALID", "MCP serving is not enabled");
    }
    const verifier: InboundAuthVerifier = {
      headerNames: ["Authorization"],
      async verify(request) {
        const token = readBearerToken(request.headers);
        if (token === undefined) return undefined;
        const matched = matchMcpToken(mcpConfig.tokens, token, tenantId);
        if (matched === undefined) return undefined;
        const scopes = [
          ...new Set([
            ...(matched.scopes ?? []),
            ...admin.getBundleRequiredScopes(tenantId, bundleId),
          ]),
        ];
        const principalId = `mcp:${matched.tokenId}`;
        const context: ToolContext = {
          requestId: `mcp-${Date.now()}`,
          tenantId,
          principal: { id: principalId, scopes },
        };
        const authInfo: AuthInfo = {
          token,
          clientId: principalId,
          scopes,
          extra: { tenantId, bundleId, principalId },
        };
        return { context, authInfo };
      },
    };
    const mcpServerOptions: McpServerOptions = {
      name: `bundle-${bundleId}`,
      version: "0.1.0",
      createContext: (request) => {
        const extra = request.authInfo?.extra as
          { tenantId?: unknown; principalId?: unknown } | undefined;
        if (
          typeof extra?.tenantId !== "string" ||
          extra.tenantId.length === 0
        ) {
          throw new RuntimeError(
            "AUTH_REQUIRED",
            "Authenticated MCP context is required",
          );
        }
        return {
          requestId: `mcp-${String(request.id)}`,
          tenantId: extra.tenantId,
          principal: {
            id:
              typeof extra.principalId === "string"
                ? extra.principalId
                : "mcp-client",
            scopes: request.authInfo?.scopes ?? [],
          },
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
        };
      },
    };
    const handler = createMcpHttpHandler(runtime, mcpServerOptions, {
      path: "/mcp",
      host: bindHost,
      requireInboundAuth: true,
      verifier,
    });
    mcpHandlers.set(cacheKey, handler);
    return handler;
  };

  const handleMcpRequest = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<boolean> => {
    if (mcpConfig === undefined || mcpMountPath === undefined) return false;
    const parsed = new URL(request.url ?? "/", "http://localhost");
    const prefix = `${mcpMountPath}/`;
    if (!parsed.pathname.startsWith(prefix)) return false;
    const remainder = parsed.pathname.slice(prefix.length).replace(/\/+$/, "");
    const parts = remainder.split("/");
    if (parts.length !== 2) {
      writeJsonResponse(response, 404, {
        error: { code: "ADMIN_ROUTE_NOT_FOUND", message: "Not Found" },
      });
      return true;
    }
    let tenantId: string;
    let bundleId: string;
    try {
      tenantId = decodeURIComponent(parts[0] ?? "");
      bundleId = decodeURIComponent(parts[1] ?? "");
    } catch {
      writeJsonResponse(response, 400, {
        error: { code: "ADMIN_REQUEST_INVALID", message: "Invalid MCP path" },
      });
      return true;
    }
    if (tenantId.length === 0 || bundleId.length === 0) {
      writeJsonResponse(response, 400, {
        error: { code: "ADMIN_REQUEST_INVALID", message: "Invalid MCP path" },
      });
      return true;
    }
    const token = readBearerToken(request.headers);
    if (
      token === undefined ||
      matchMcpToken(mcpConfig.tokens, token, tenantId) === undefined
    ) {
      writeMcpUnauthorized(response);
      return true;
    }
    let handler: NodeMcpHttpHandler;
    try {
      handler = resolveBundleHandler(tenantId, bundleId);
    } catch (error) {
      if (error instanceof DeclarativeAdminError) {
        writeJsonResponse(response, error.status, {
          error: { code: error.code, message: error.message },
        });
      } else {
        writeJsonResponse(response, 500, {
          error: {
            code: "ADMIN_INTERNAL",
            message: "Failed to create bundle MCP endpoint",
          },
        });
      }
      return true;
    }
    const originalUrl = request.url;
    request.url = `/mcp${parsed.search}`;
    try {
      await handler.handler(request, response);
    } finally {
      request.url = originalUrl;
    }
    return true;
  };

  const server = createServer((request, response) => {
    void handleMcpRequest(request, response)
      .then((handled) => {
        if (handled) return;
        return handleNodeRequest(
          admin,
          allowedHosts,
          maxRequestBytes,
          request,
          response,
          options.logger,
        );
      })
      .catch((error: unknown) => {
        if (!response.headersSent) {
          writeJsonResponse(response, 500, {
            error: {
              code: "ADMIN_INTERNAL",
              message:
                error instanceof Error ? error.message : "The request failed",
            },
          });
        }
      });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.removeListener("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.removeListener("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, bindHost);
  });

  const address = server.address() as AddressInfo;
  const displayHost = bindsAllInterfaces ? DEFAULT_HOST : bindHost;
  const url = `http://${formatHost(displayHost)}:${address.port}`;

  options.logger?.info("Declarative admin listening", {
    url,
    allowRemote,
  });
  if (bindsAllInterfaces) {
    options.logger?.warn(
      "Declarative admin is bound to all interfaces; Host header validation is disabled",
      { url },
    );
  }

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      await Promise.allSettled(
        [...mcpHandlers.values()].map((handler) => handler.close()),
      );
      mcpHandlers.clear();
    })();
    return closing;
  };

  const onAbort = (): void => {
    void close();
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  return {
    url,
    host: displayHost,
    port: address.port,
    ...(mcpMountPath !== undefined ? { mcpPath: mcpMountPath } : {}),
    close: async () => {
      options.signal?.removeEventListener("abort", onAbort);
      await close();
    },
  };
}

interface ResolvedMcpServerOptions {
  readonly mountPath: string;
  readonly tokens: readonly DeclarativeAdminServerMcpToken[];
}

function normalizeMcpServerOptions(
  option: boolean | DeclarativeAdminServerMcpOptions | undefined,
  admin: DeclarativeAdmin,
): ResolvedMcpServerOptions | undefined {
  if (option === undefined || option === false) return undefined;
  const config: DeclarativeAdminServerMcpOptions =
    option === true ? {} : option;
  if (config.enabled === false) return undefined;
  const mountPath = normalizeMcpMountPath(config.mountPath ?? "/mcp");
  const tokens =
    config.tokens !== undefined && config.tokens.length > 0
      ? config.tokens
      : admin.tokens.map((token) => ({
          token: token.token,
          tokenId: token.id,
          tenants: token.tenants,
        }));
  if (tokens.length === 0) return undefined;
  return { mountPath, tokens };
}

function normalizeMcpMountPath(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new TypeError("MCP mountPath must be a non-empty path");
  }
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.replace(/\/+$/, "") || "/mcp";
}

function readBearerToken(
  headers: IncomingMessage["headers"],
): string | undefined {
  const authHeader = headers.authorization;
  if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
    return undefined;
  }
  const token = authHeader.slice(7).trim();
  return token.length > 0 ? token : undefined;
}

function tokensEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  );
}

function matchMcpToken(
  tokens: readonly DeclarativeAdminServerMcpToken[],
  token: string,
  tenantId: string,
): DeclarativeAdminServerMcpToken | undefined {
  for (const candidate of tokens) {
    if (!tokensEqual(candidate.token, token)) continue;
    if (candidate.tenants !== "*" && !candidate.tenants.includes(tenantId)) {
      continue;
    }
    return candidate;
  }
  return undefined;
}

function writeJsonResponse(
  response: ServerResponse,
  status: number,
  payload: unknown,
): void {
  if (response.writableEnded) return;
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

function writeMcpUnauthorized(response: ServerResponse): void {
  if (response.writableEnded) return;
  const body = JSON.stringify({
    jsonrpc: "2.0",
    error: {
      code: -32001,
      message: "Unauthorized: valid inbound credentials required",
    },
    id: null,
  });
  response.writeHead(401, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "www-authenticate":
      'Bearer resource_metadata="/.well-known/oauth-protected-resource", error="invalid_token"',
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

async function handleNodeRequest(
  admin: DeclarativeAdmin,
  allowedHosts: ReadonlySet<string>,
  maxRequestBytes: number,
  request: IncomingMessage,
  response: ServerResponse,
  logger: Logger | undefined,
): Promise<void> {
  const reject = (
    status: number,
    code: DeclarativeAdminErrorCode,
    message: string,
  ): void => {
    if (response.writableEnded) return;
    const payload = JSON.stringify({ error: { code, message } });
    response.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-length": Buffer.byteLength(payload),
    });
    response.end(payload);
  };

  try {
    const hostHeader = readHostHeader(request);
    if (hostHeader === undefined) {
      reject(400, "ADMIN_REQUEST_INVALID", "A valid Host header is required");
      return;
    }

    let hostname: string;
    try {
      hostname = normalizeHostname(new URL(`http://${hostHeader}`).hostname);
    } catch {
      reject(400, "ADMIN_REQUEST_INVALID", "Host header is invalid");
      return;
    }
    if (allowedHosts.size > 0 && !allowedHosts.has(hostname)) {
      reject(
        403,
        "ADMIN_ORIGIN_FORBIDDEN",
        "Host header is not an allowed admin hostname",
      );
      return;
    }

    const origin = request.headers.origin;
    if (origin !== undefined) {
      if (
        typeof origin !== "string" ||
        origin.toLowerCase() !== `http://${hostHeader.toLowerCase()}`
      ) {
        reject(
          403,
          "ADMIN_ORIGIN_FORBIDDEN",
          "Cross-origin admin requests are not allowed",
        );
        return;
      }
    }

    const fetchSite = request.headers["sec-fetch-site"];
    if (
      fetchSite !== undefined &&
      fetchSite !== "same-origin" &&
      fetchSite !== "none"
    ) {
      reject(
        403,
        "ADMIN_ORIGIN_FORBIDDEN",
        "Cross-site admin requests are not allowed",
      );
      return;
    }

    const method = request.method ?? "GET";
    const isBodyMethod = method !== "GET" && method !== "HEAD";

    const headers = new Headers();
    const raw = request.rawHeaders;
    for (let index = 0; index + 1 < raw.length; index += 2) {
      const name = raw[index];
      const value = raw[index + 1];
      if (name === undefined || value === undefined) continue;
      if (UNSAFE_REQUEST_HEADERS.has(name.toLowerCase())) continue;
      try {
        headers.append(name, value);
      } catch {
        reject(400, "ADMIN_REQUEST_INVALID", "Request headers are invalid");
        return;
      }
    }

    let body: Uint8Array | undefined;
    if (isBodyMethod) {
      const read = await readRequestBody(request, maxRequestBytes);
      if (!read.ok) {
        reject(413, "ADMIN_REQUEST_TOO_LARGE", read.message);
        return;
      }
      body = read.body;
    }

    const url = new URL(request.url ?? "/", `http://${hostHeader}`);
    const adminRequest = new Request(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body: new Uint8Array(body) }),
    });

    const adminResponse = await admin.handle(adminRequest);
    if (response.writableEnded) return;

    const responseHeaders: Record<string, string> = {};
    adminResponse.headers.forEach((value, name) => {
      responseHeaders[name] = value;
    });
    const payload = Buffer.from(await adminResponse.arrayBuffer());
    response.writeHead(adminResponse.status, responseHeaders);
    response.end(method === "HEAD" ? undefined : payload);
  } catch (error) {
    logger?.error("Declarative admin transport failure", {
      error: error instanceof Error ? error.name : "unknown",
    });
    reject(500, "ADMIN_INTERNAL", "The admin request failed");
  }
}

function readHostHeader(request: IncomingMessage): string | undefined {
  const host = request.headers.host;
  if (typeof host !== "string" || host.length === 0) return undefined;
  // Reject userinfo, whitespace, and paths smuggled into the Host header.
  if (!/^[A-Za-z0-9._:[\]-]+(?::\d{1,5})?$/.test(host)) return undefined;
  return host;
}

function formatHost(hostname: string): string {
  return isIP(hostname) === 6 ? `[${hostname}]` : hostname;
}

function isLoopbackHost(hostname: string): boolean {
  if (LOOPBACK_HOSTS.includes(hostname)) return true;
  return isIP(hostname) === 4 && hostname.startsWith("127.");
}

type BodyReadResult =
  | { readonly ok: true; readonly body: Uint8Array }
  | { readonly ok: false; readonly message: string };

function readRequestBody(
  request: IncomingMessage,
  maxBytes: number,
): Promise<BodyReadResult> {
  const declared = request.headers["content-length"];
  if (typeof declared === "string") {
    const length = Number(declared);
    if (!Number.isInteger(length) || length < 0) {
      return Promise.resolve({
        ok: false,
        message: "Content-Length must be a non-negative integer",
      });
    }
    if (length > maxBytes) {
      return Promise.resolve({
        ok: false,
        message: `Request body exceeds the ${maxBytes} byte limit`,
      });
    }
  }

  return new Promise<BodyReadResult>((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = (result: BodyReadResult): void => {
      if (settled) return;
      settled = true;
      request.removeListener("data", onData);
      request.removeListener("end", onEnd);
      request.removeListener("error", onError);
      resolve(result);
    };

    function onData(chunk: Buffer): void {
      if (settled) return;
      total += chunk.byteLength;
      if (total > maxBytes) {
        finish({
          ok: false,
          message: `Request body exceeds the ${maxBytes} byte limit`,
        });
        // Drain the rest without buffering so the connection stays usable.
        request.resume();
        return;
      }
      chunks.push(chunk);
    }

    function onEnd(): void {
      finish({ ok: true, body: new Uint8Array(Buffer.concat(chunks, total)) });
    }

    function onError(): void {
      finish({ ok: false, message: "Request body could not be read" });
    }

    request.on("data", onData);
    request.on("end", onEnd);
    request.on("error", onError);
  });
}
