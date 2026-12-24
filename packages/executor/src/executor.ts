import { randomUUID } from "node:crypto";
import {
  type Logger,
  RuntimeError,
  type ToolCachePolicy,
  type ToolContext,
  type ToolDefinition,
  type ToolOutputPolicy,
  validateJsonSchema,
} from "@chainmcp/core";
import {
  deriveToolAnnotations,
  type CompiledOperation,
  type CompiledRequestBody,
  type CompiledResponse,
  type RequestBodyKind,
} from "@chainmcp/compiler";
import {
  normalizeUpstreamCredential,
  type OAuthTokenFetcher,
  type UpstreamCredential,
  type UpstreamCredentialProvider,
} from "@chainmcp/auth";

import {
  DEFAULT_MAX_URL_LENGTH,
  effectivePort,
  normalizeAllowedHost,
  normalizeHostname,
  resolveDestination,
  systemHostResolver,
  type DestinationPolicy,
} from "./destination.js";
import {
  DestinationPolicyError,
  InvalidResponseError,
  RedirectLimitError,
  RequestBuildError,
  ResponseTooLargeError,
  UnsupportedResponseError,
  UpstreamStatusError,
} from "./errors.js";
import { createNodeUpstreamTransport } from "./transport.js";
import { createTokenEndpointFetcher } from "./oauth-egress.js";
import { createStopSignal, type StopSignal } from "./stop-signal.js";
import type {
  HostResolver,
  UpstreamExecutor,
  UpstreamExecutorOptions,
  UpstreamTransport,
  UpstreamTransportResponse,
} from "./types.js";

export const EXECUTOR_VERSION = "0.1.0";
export const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000;
export const MAX_RESPONSE_BYTES_LIMIT = 10_000_000;
export const DEFAULT_MAX_REQUEST_BYTES = 1_000_000;
export const MAX_REQUEST_BYTES_LIMIT = 10_000_000;
export const DEFAULT_MAX_MULTIPART_PART_BYTES = 1_000_000;
export const DEFAULT_MAX_REDIRECTS = 3;
export const MAX_REDIRECTS_LIMIT = 5;
export const DEFAULT_TIMEOUT_MS = 15_000;
export const MAX_TIMEOUT_MS = 120_000;
export const MAX_REQUEST_HEADER_BYTES = 16_384;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const HTTP_METHODS = new Set([
  "GET",
  "PUT",
  "POST",
  "DELETE",
  "OPTIONS",
  "HEAD",
  "PATCH",
  "TRACE",
]);
const RESERVED_REQUEST_HEADERS = new Set([
  "__proto__",
  "accept",
  "accept-encoding",
  "authorization",
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "cookie",
  "expect",
  "host",
  "proxy-authorization",
  "proxy-connection",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "user-agent",
]);
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * True when a header name is owned by the transport or by credentials and may
 * not be supplied as a tool input parameter.
 */
export function isReservedRequestHeader(name: string): boolean {
  return RESERVED_REQUEST_HEADERS.has(name.toLowerCase());
}

/** Validates RFC 7230 header field-name syntax for an input parameter. */
export function isValidRequestHeaderName(name: string): boolean {
  return HEADER_NAME.test(name);
}

interface NormalizedExecutorOptions {
  baseUrl: URL;
  allowInsecureHttp: boolean;
  policy: DestinationPolicy;
  resolver: HostResolver;
  transport: UpstreamTransport;
  credentialProvider?: UpstreamCredentialProvider;
  /** Token endpoint fetcher that reuses the executor's outbound policy. */
  tokenEndpointFetch?: OAuthTokenFetcher;
  maxResponseBytes: number;
  maxRequestBytes: number;
  maxMultipartPartBytes: number;
  maxRedirects: number;
  timeoutMs: number;
  validateResponses: "off" | "warn" | "enforce";
  logger?: Logger;
  defaultReadCacheTtlSeconds?: number;
  contractRevision?: string;
  ownerTenantId?: string;
}

interface BuiltRequest {
  url: URL;
  method: string;
  headers: Readonly<Record<string, string>>;
  body?: Uint8Array;
}

/**
 * Creates an executor that turns compiled operations into runtime tools.
 * `execute` maps declared path/query/header parameters and a JSON `body` into a
 * bounded upstream request, follows only same-host redirects, returns parsed
 * JSON, and injects upstream credentials when a provider is configured.
 *
 * Inbound caller identity never reaches the upstream request: credentials come
 * from the configured provider, resolved per scheme and tenant. Nothing is
 * resolved when no provider is configured.
 */
export function createUpstreamExecutor(
  options: UpstreamExecutorOptions,
): UpstreamExecutor {
  const settings = normalizeOptions(options);

  function createTool(operation: CompiledOperation): ToolDefinition {
    validateOperation(operation);
    const isReadOnly =
      operation.readOnly ||
      operation.method === "get" ||
      operation.method === "head";
    const cache: ToolCachePolicy | undefined =
      (operation as { cache?: ToolCachePolicy }).cache ??
      (isReadOnly &&
      settings.defaultReadCacheTtlSeconds !== undefined &&
      settings.defaultReadCacheTtlSeconds > 0
        ? { ttlSeconds: settings.defaultReadCacheTtlSeconds }
        : undefined);

    const output: ToolOutputPolicy | undefined =
      (operation as { output?: ToolOutputPolicy }).output ??
      (operation as { outputPolicy?: ToolOutputPolicy }).outputPolicy;
    const timeoutMs: number | undefined = (operation as { timeoutMs?: number })
      .timeoutMs;

    const tool: ToolDefinition = {
      name: operation.name,
      description: operation.description,
      inputSchema: operation.inputSchema,
      annotations: deriveToolAnnotations(operation.method),
      operation: operation.operation,
      execute: (input: unknown, context: ToolContext) =>
        executeOperation(operation, input, context, settings),
      ...(cache !== undefined ? { cache } : {}),
      ...(output !== undefined ? { output } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(settings.contractRevision !== undefined || cache !== undefined
        ? { contractRevision: settings.contractRevision ?? "contract-rev-1" }
        : {}),
      ...(settings.ownerTenantId === undefined
        ? {}
        : { ownerTenantId: settings.ownerTenantId }),
    };
    return tool;
  }

  return {
    createTool,
    createTools: (operations) => operations.map(createTool),
  };
}

async function executeOperation(
  operation: CompiledOperation,
  input: unknown,
  context: ToolContext,
  settings: NormalizedExecutorOptions,
): Promise<unknown> {
  if (context.signal?.aborted) {
    throw new RuntimeError("CANCELLED", "Tool call was cancelled", {
      cause: context.signal.reason,
    });
  }
  const effectiveTimeoutMs =
    (operation as { timeoutMs?: number }).timeoutMs ?? settings.timeoutMs;
  const stop = createStopSignal(context.signal, effectiveTimeoutMs);
  try {
    const credentials = await abortable(
      resolveUpstreamCredentials(operation, context, settings, stop.signal),
      stop.signal,
    );
    let current = buildInitialRequest(
      operation,
      input,
      resolveEffectiveBaseUrl(
        operation,
        settings.baseUrl,
        settings.allowInsecureHttp,
      ),
      settings.maxRequestBytes,
      settings.policy.maxUrlLength,
      credentials,
      settings.maxMultipartPartBytes,
    );
    for (let redirects = 0; ; redirects += 1) {
      const destination = await abortable(
        resolveDestination(current.url, settings.policy, settings.resolver),
        stop.signal,
      );
      const response = await abortable(
        settings.transport.request({
          url: destination.url,
          hostname: destination.hostname,
          address: destination.address,
          family: destination.family,
          method: current.method,
          headers: current.headers,
          ...(current.body === undefined ? {} : { body: current.body }),
          maxResponseBytes: settings.maxResponseBytes,
          signal: stop.signal,
        }),
        stop.signal,
      );
      if (response.body.byteLength > settings.maxResponseBytes) {
        throw new ResponseTooLargeError();
      }

      const location = headerValue(response.headers, "location");
      if (REDIRECT_STATUSES.has(response.status) && location !== undefined) {
        if (redirects >= settings.maxRedirects) {
          throw new RedirectLimitError();
        }
        if (location.trim().length === 0) {
          throw new InvalidResponseError("Upstream redirect had no location");
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, current.url);
        } catch {
          throw new InvalidResponseError(
            "Upstream redirect location is invalid",
          );
        }
        let nextHostname: string;
        try {
          nextHostname = normalizeHostname(nextUrl.hostname);
        } catch {
          throw new DestinationPolicyError(
            "Upstream redirect location is invalid",
          );
        }
        if (nextHostname !== destination.hostname) {
          // Cross-host redirects would forward caller-supplied header
          // parameters to a different host. Keep the chain same-origin.
          throw new DestinationPolicyError(
            "Upstream redirects must not change host",
          );
        }
        const redirect = redirectRequest(current.method, response.status);
        current = {
          url: nextUrl,
          method: redirect.method,
          headers: redirect.dropBody
            ? withoutHeaders(current.headers, [
                "content-type",
                "content-length",
              ])
            : current.headers,
          ...(redirect.dropBody || current.body === undefined
            ? {}
            : { body: current.body }),
        };
        continue;
      }

      if (response.status < 200 || response.status >= 300) {
        throw new UpstreamStatusError(response.status);
      }
      const result = parseJsonResponse(response);
      if (settings.validateResponses !== "off") {
        validateUpstreamResponse(operation, response.status, result, settings);
      }
      if (stop.signal.aborted) {
        throw stop.signal.reason ?? new Error("Upstream request was aborted");
      }
      return result;
    }
  } catch (error) {
    throw mapExecutionError(error, stop, context.signal);
  } finally {
    stop.dispose();
  }
}

function normalizeOptions(
  options: UpstreamExecutorOptions,
): NormalizedExecutorOptions {
  if (
    typeof options !== "object" ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new TypeError("Executor options must be an object");
  }
  let baseUrl: URL;
  try {
    baseUrl = new URL(options.baseUrl);
  } catch {
    throw new TypeError("Executor baseUrl must be an absolute URL");
  }
  if (baseUrl.username.length > 0 || baseUrl.password.length > 0) {
    throw new TypeError("Executor baseUrl must not contain credentials");
  }
  if (baseUrl.protocol !== "https:" && baseUrl.protocol !== "http:") {
    throw new TypeError("Executor baseUrl must use HTTP or HTTPS");
  }
  if (baseUrl.search.length > 0 || baseUrl.hash.length > 0) {
    throw new TypeError(
      "Executor baseUrl must not contain a query or fragment",
    );
  }
  if (baseUrl.port.length > 0) {
    const port = Number(baseUrl.port);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new TypeError("Executor baseUrl port is invalid");
    }
  }
  const allowInsecureHttp = options.allowInsecureHttp ?? false;
  if (typeof allowInsecureHttp !== "boolean") {
    throw new TypeError(
      "Executor option 'allowInsecureHttp' must be a boolean",
    );
  }
  if (baseUrl.protocol === "http:" && !allowInsecureHttp) {
    throw new TypeError(
      "Executor baseUrl uses HTTP; set allowInsecureHttp to opt in",
    );
  }
  if (
    !Array.isArray(options.allowedHosts) ||
    options.allowedHosts.length === 0
  ) {
    throw new TypeError(
      "Executor option 'allowedHosts' must be a non-empty array",
    );
  }
  const allowedHosts = new Set(
    options.allowedHosts.map((host) => normalizeAllowedHost(host)),
  );
  const baseHostname = normalizeHostname(baseUrl.hostname);
  if (!allowedHosts.has(baseHostname)) {
    throw new TypeError("Executor baseUrl host must be allowlisted");
  }
  baseUrl.hostname = baseHostname.includes(":")
    ? `[${baseHostname}]`
    : baseHostname;

  const maxResponseBytes = boundedInteger(
    "maxResponseBytes",
    options.maxResponseBytes,
    DEFAULT_MAX_RESPONSE_BYTES,
    MAX_RESPONSE_BYTES_LIMIT,
  );
  const maxRequestBytes = boundedInteger(
    "maxRequestBytes",
    options.maxRequestBytes,
    DEFAULT_MAX_REQUEST_BYTES,
    MAX_REQUEST_BYTES_LIMIT,
  );
  const maxMultipartPartBytes = boundedInteger(
    "maxMultipartPartBytes",
    options.maxMultipartPartBytes,
    DEFAULT_MAX_MULTIPART_PART_BYTES,
    MAX_REQUEST_BYTES_LIMIT,
  );
  const maxRedirects = boundedInteger(
    "maxRedirects",
    options.maxRedirects,
    DEFAULT_MAX_REDIRECTS,
    MAX_REDIRECTS_LIMIT,
    0,
  );
  const timeoutMs = boundedInteger(
    "timeoutMs",
    options.timeoutMs,
    DEFAULT_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
  );
  if (
    options.contractRevision !== undefined &&
    (typeof options.contractRevision !== "string" ||
      options.contractRevision.trim().length === 0)
  ) {
    throw new TypeError(
      "Executor option 'contractRevision' must be a non-empty string",
    );
  }
  if (
    options.ownerTenantId !== undefined &&
    (typeof options.ownerTenantId !== "string" ||
      options.ownerTenantId.trim().length === 0)
  ) {
    throw new TypeError(
      "Executor option 'ownerTenantId' must be a non-empty string",
    );
  }

  if (
    options.credentialProvider !== undefined &&
    (typeof options.credentialProvider !== "object" ||
      options.credentialProvider === null ||
      typeof options.credentialProvider.resolveCredential !== "function")
  ) {
    throw new TypeError(
      "Executor option 'credentialProvider' must be an object with resolveCredential",
    );
  }

  const resolver = options.resolveHost ?? systemHostResolver;
  const transport = options.transport ?? createNodeUpstreamTransport();

  const validateResponses = options.validateResponses ?? "warn";
  if (
    validateResponses !== "off" &&
    validateResponses !== "warn" &&
    validateResponses !== "enforce"
  ) {
    throw new TypeError(
      "Executor option 'validateResponses' must be 'off', 'warn', or 'enforce'",
    );
  }

  return {
    baseUrl,
    allowInsecureHttp,
    policy: {
      allowedHosts,
      protocol: baseUrl.protocol as "http:" | "https:",
      port: effectivePort(baseUrl),
      allowInsecureHttp,
      maxUrlLength: DEFAULT_MAX_URL_LENGTH,
    },
    resolver,
    transport,
    validateResponses,
    ...(options.logger !== undefined ? { logger: options.logger } : {}),
    ...(options.credentialProvider === undefined
      ? {}
      : {
          credentialProvider: options.credentialProvider,
          // Token acquisition is outbound HTTP: run it through the same
          // policy and pinned transport as upstream requests.
          tokenEndpointFetch: createTokenEndpointFetcher({
            resolver,
            transport,
          }),
        }),
    maxResponseBytes,
    maxRequestBytes,
    maxMultipartPartBytes,
    maxRedirects,
    timeoutMs,
    ...(options.defaultReadCacheTtlSeconds !== undefined &&
    options.defaultReadCacheTtlSeconds > 0
      ? { defaultReadCacheTtlSeconds: options.defaultReadCacheTtlSeconds }
      : {}),
    ...(options.contractRevision === undefined
      ? {}
      : { contractRevision: options.contractRevision }),
    ...(options.ownerTenantId === undefined
      ? {}
      : { ownerTenantId: options.ownerTenantId }),
  };
}

function validateOperation(operation: CompiledOperation): void {
  if (typeof operation !== "object" || operation === null) {
    throw new TypeError("Compiled operation must be an object");
  }
  if (typeof operation.name !== "string" || operation.name.length === 0) {
    throw new TypeError("Compiled operation requires a name");
  }
  if (typeof operation.method !== "string") {
    throw new TypeError("Compiled operation method must be a string");
  }
  if (typeof operation.path !== "string" || !operation.path.startsWith("/")) {
    throw new TypeError("Compiled operation path must start with '/'");
  }
  if (operation.path.includes("?") || operation.path.includes("#")) {
    throw new TypeError(
      "Compiled operation path must not contain a query or fragment",
    );
  }
  if (!HTTP_METHODS.has(operation.method.toUpperCase())) {
    throw new TypeError("Compiled operation method is not supported");
  }
  if (!Array.isArray(operation.parameters)) {
    throw new TypeError("Compiled operation requires parameter metadata");
  }
  for (const parameter of operation.parameters) {
    if (
      typeof parameter !== "object" ||
      parameter === null ||
      typeof parameter.name !== "string" ||
      parameter.name.length === 0 ||
      (parameter.in !== "path" &&
        parameter.in !== "query" &&
        parameter.in !== "header" &&
        parameter.in !== "cookie") ||
      typeof parameter.required !== "boolean"
    ) {
      throw new TypeError("Compiled operation has invalid parameter metadata");
    }
  }
  if (
    operation.requestBody !== undefined &&
    (typeof operation.requestBody !== "object" ||
      operation.requestBody === null ||
      typeof operation.requestBody.mediaType !== "string" ||
      typeof operation.requestBody.required !== "boolean")
  ) {
    throw new TypeError("Compiled operation has invalid request body metadata");
  }
}

async function resolveUpstreamCredentials(
  operation: CompiledOperation,
  context: ToolContext,
  settings: NormalizedExecutorOptions,
  signal?: AbortSignal,
): Promise<readonly UpstreamCredential[] | undefined> {
  const policy = operation.authentication;
  if (!policy || policy.alternatives.length === 0) {
    return undefined;
  }

  const provider = settings.credentialProvider;

  for (const alternative of policy.alternatives) {
    if (alternative.schemes.length === 0) {
      return [];
    }

    if (!provider) {
      continue;
    }

    let allSchemesResolved = true;
    const resolvedSchemes: UpstreamCredential[] = [];

    for (const scheme of alternative.schemes) {
      let cred: UpstreamCredential | undefined;
      try {
        const resolved = await provider.resolveCredential({
          tenantId: context.tenantId,
          ...(context.principal?.id !== undefined
            ? { principalId: context.principal.id }
            : {}),
          toolName: operation.name,
          schemeName: scheme.name,
          schemeType: scheme.type,
          ...(scheme.parameterName !== undefined
            ? { parameterName: scheme.parameterName }
            : {}),
          ...(scheme.parameterLocation !== undefined
            ? { parameterLocation: scheme.parameterLocation }
            : {}),
          ...(scheme.httpScheme !== undefined
            ? { httpScheme: scheme.httpScheme }
            : {}),
          ...(scheme.scopes !== undefined && scheme.scopes.length > 0
            ? { requiredScopes: scheme.scopes }
            : {}),
          ...(signal !== undefined ? { signal } : {}),
          ...(settings.tokenEndpointFetch !== undefined
            ? { tokenEndpointFetch: settings.tokenEndpointFetch }
            : {}),
        });
        // Providers are deployment code: whatever they return is validated
        // here, and invalid material counts as an unresolved scheme so the
        // call fails closed instead of sending a malformed credential.
        cred = normalizeUpstreamCredential(resolved);
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        throw new RuntimeError("AUTH_REQUIRED", "Authentication required", {
          cause: error,
        });
      }

      if (!cred) {
        allSchemesResolved = false;
        break;
      }
      resolvedSchemes.push(cred);
    }

    if (allSchemesResolved) {
      return resolvedSchemes;
    }
  }

  if (policy.allowsAnonymous) {
    return [];
  }

  throw new RuntimeError("AUTH_REQUIRED", "Authentication required");
}

function resolveEffectiveBaseUrl(
  operation: {
    servers?: readonly {
      url: string;
      variables?: Readonly<Record<string, { default: string }>>;
    }[];
  },
  fallback: URL,
  allowInsecureHttp: boolean,
): URL {
  const server = operation.servers?.[0];
  if (!server) return fallback;
  const substituted = server.url.replace(
    /\{([^{}]+)\}/g,
    (_m, name: string) => server.variables?.[name]?.default ?? `{${name}}`,
  );
  let base: URL;
  try {
    base = substituted.startsWith("/")
      ? new URL(substituted, fallback)
      : new URL(substituted);
  } catch {
    throw new RequestBuildError("Operation server URL could not be built");
  }
  if (base.username || base.password) {
    throw new RequestBuildError(
      "Operation server URL must not contain credentials",
    );
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") {
    throw new RequestBuildError("Operation server URL must use HTTP or HTTPS");
  }
  if (base.protocol === "http:" && !allowInsecureHttp) {
    throw new RequestBuildError(
      "Operation server URL uses HTTP; set allowInsecureHttp to opt in",
    );
  }
  return base;
}

function buildInitialRequest(
  operation: CompiledOperation,
  input: unknown,
  baseUrl: URL,
  maxRequestBytes: number,
  maxUrlLength: number,
  credentials?: readonly UpstreamCredential[],
  maxMultipartPartBytes = DEFAULT_MAX_MULTIPART_PART_BYTES,
): BuiltRequest {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new RequestBuildError("Input must be an object");
  }
  const values = input as Readonly<Record<string, unknown>>;
  const path = buildPath(operation, values, maxUrlLength);
  const basePath =
    baseUrl.pathname === "/" ? "" : baseUrl.pathname.replace(/\/$/, "");
  let url: URL;
  try {
    url = new URL(`${baseUrl.origin}${basePath}${path}`);
  } catch {
    throw new RequestBuildError("Upstream URL could not be built");
  }

  for (const parameter of operation.parameters) {
    if (parameter.in !== "query") continue;
    if (!Object.hasOwn(values, parameter.name)) continue;
    appendQuery(url, parameter, values[parameter.name], maxUrlLength);
  }

  // A null prototype prevents a header named `__proto__` from mutating the
  // object's prototype; the name is also rejected below.
  const headers = Object.create(null) as Record<string, string>;
  headers.accept = "application/json";
  headers["accept-encoding"] = "identity";
  headers["user-agent"] = `chainmcp-executor/${EXECUTOR_VERSION}`;
  for (const parameter of operation.parameters) {
    if (parameter.in !== "header") continue;
    if (!Object.hasOwn(values, parameter.name)) continue;
    if (!HEADER_NAME.test(parameter.name)) {
      throw new RequestBuildError("Header parameter name is invalid");
    }
    if (RESERVED_REQUEST_HEADERS.has(parameter.name.toLowerCase())) {
      throw new RequestBuildError("Header parameter is reserved");
    }
    headers[parameter.name] = serializeHeader(
      valueOf(values, parameter.name),
      parameter,
    );
  }

  for (const parameter of operation.parameters) {
    if (parameter.in !== "cookie") continue;
    if (!Object.hasOwn(values, parameter.name)) {
      if (parameter.required) {
        throw new RequestBuildError("Cookie parameter is missing");
      }
      continue;
    }
    const rawVal = valueOf(values, parameter.name);
    if (rawVal === undefined) {
      if (parameter.required) {
        throw new RequestBuildError("Cookie parameter is missing");
      }
      continue;
    }
    if (!HEADER_NAME.test(parameter.name)) {
      throw new RequestBuildError("Cookie parameter name is invalid");
    }
    const lowerName = parameter.name.toLowerCase();
    if (
      lowerName === "__proto__" ||
      lowerName === "prototype" ||
      lowerName === "constructor"
    ) {
      throw new RequestBuildError("Cookie parameter name is reserved");
    }
    const serializedCookie = serializeCookieValue(rawVal, parameter.name);
    injectCookie(headers, parameter.name, serializedCookie);
  }

  if (credentials) {
    for (const cred of credentials) {
      if (cred.type === "apiKey") {
        if (cred.location === "header") {
          validateCredentialName(cred.name, "header");
          deleteHeaderCaseInsensitive(headers, cred.name);
          headers[cred.name.toLowerCase()] = assertHeaderValue(cred.value);
        } else if (cred.location === "query") {
          validateCredentialName(cred.name, "query");
          url.searchParams.delete(cred.name);
          appendQuery(url, { name: cred.name }, cred.value, maxUrlLength);
        } else if (cred.location === "cookie") {
          validateCredentialName(cred.name, "cookie");
          injectCookie(headers, cred.name, cred.value);
        }
      } else if (cred.type === "http") {
        deleteHeaderCaseInsensitive(headers, "authorization");
        if (cred.scheme === "bearer") {
          headers["authorization"] = assertHeaderValue(`Bearer ${cred.token}`);
        } else if (cred.scheme === "basic") {
          const auth = Buffer.from(
            `${cred.username}:${cred.password}`,
            "utf8",
          ).toString("base64");
          headers["authorization"] = assertHeaderValue(`Basic ${auth}`);
        }
      } else if (cred.type === "oauth2") {
        deleteHeaderCaseInsensitive(headers, "authorization");
        const tokenType = cred.tokenType ?? "Bearer";
        headers["authorization"] = assertHeaderValue(
          `${tokenType} ${cred.token}`,
        );
      }
    }
  }

  let body: Uint8Array | undefined;
  if (operation.requestBody !== undefined) {
    if (Object.hasOwn(values, "body") && values.body !== undefined) {
      const kind =
        operation.requestBody.kind ??
        resolveRequestBodyKind(operation.requestBody.mediaType);

      if (kind === "form-urlencoded") {
        body = serializeFormUrlEncoded(
          values.body,
          operation.requestBody.encodings,
          maxRequestBytes,
        );
        headers["content-type"] = "application/x-www-form-urlencoded";
      } else if (kind === "multipart") {
        const serialized = serializeMultipartFormData(
          values.body,
          operation.requestBody.encodings,
          maxMultipartPartBytes,
          maxRequestBytes,
        );
        body = serialized.body;
        headers["content-type"] = serialized.contentType;
      } else {
        let serialized: string | undefined;
        try {
          serialized = JSON.stringify(values.body);
        } catch {
          throw new RequestBuildError("Request body could not be serialized");
        }
        if (serialized === undefined) {
          throw new RequestBuildError("Request body could not be serialized");
        }
        body = new TextEncoder().encode(serialized);
        if (body.byteLength > maxRequestBytes) {
          throw new RequestBuildError("Request body exceeded the size limit");
        }
        const mediaType = operation.requestBody.mediaType;
        if (
          typeof mediaType !== "string" ||
          mediaType.length === 0 ||
          mediaType.length > MAX_REQUEST_HEADER_BYTES ||
          hasControlCharacter(mediaType)
        ) {
          throw new RequestBuildError("Request body media type is invalid");
        }
        headers["content-type"] = mediaType;
      }
    } else if (operation.requestBody.required) {
      throw new RequestBuildError("Required request body is missing");
    }
  } else if (Object.hasOwn(values, "body") && values.body !== undefined) {
    throw new RequestBuildError("Operation does not accept a request body");
  }

  if (url.href.length > maxUrlLength) {
    throw new RequestBuildError("Upstream URL is too long");
  }
  const encoder = new TextEncoder();
  let headerBytes = 0;
  for (const [name, headerValue] of Object.entries(headers)) {
    headerBytes +=
      encoder.encode(name).byteLength +
      encoder.encode(headerValue).byteLength +
      4;
    if (headerBytes > MAX_REQUEST_HEADER_BYTES) {
      throw new RequestBuildError("Request headers exceeded the size limit");
    }
  }
  return {
    url,
    method: operation.method.toUpperCase(),
    headers,
    ...(body === undefined ? {} : { body }),
  };
}

function serializePathParameter(
  parameter: { name: string; style?: string; explode?: boolean },
  value: unknown,
  name: string,
  maxUrlLength: number,
): string {
  const style = parameter.style ?? "simple";
  const explode = parameter.explode ?? false;
  const enc = (leaf: string): string => {
    if (leaf.length > maxUrlLength) {
      throw new RequestBuildError("Upstream URL is too long");
    }
    return encodeURIComponent(leaf);
  };
  const leaf = (v: unknown): string => serializeLeaf(v);
  const simpleFalse = (): string => {
    if (Array.isArray(value))
      return value.map((item) => enc(leaf(item))).join(",");
    if (isPlainRecord(value)) {
      const flat: string[] = [];
      for (const [k, v] of flattenRecord(value)) flat.push(enc(k), enc(v));
      return flat.join(",");
    }
    return enc(leaf(value));
  };
  const simpleTrue = (): string => {
    if (Array.isArray(value))
      return value.map((item) => enc(leaf(item))).join(",");
    if (isPlainRecord(value)) {
      return flattenRecord(value)
        .map(([k, v]) => `${enc(k)}=${enc(v)}`)
        .join(",");
    }
    return enc(leaf(value));
  };
  let result: string;
  if (style === "label") {
    if (explode) {
      if (Array.isArray(value)) {
        result = "." + value.map((item) => enc(leaf(item))).join(".");
      } else if (isPlainRecord(value)) {
        result =
          "." +
          flattenRecord(value)
            .map(([k, v]) => `${enc(k)}=${enc(v)}`)
            .join(".");
      } else {
        result = "." + enc(leaf(value));
      }
    } else {
      result = "." + simpleFalse();
    }
  } else if (style === "matrix") {
    if (explode) {
      if (Array.isArray(value)) {
        result = value
          .map((item) => `;${enc(name)}=${enc(leaf(item))}`)
          .join("");
      } else if (isPlainRecord(value)) {
        result = flattenRecord(value)
          .map(([k, v]) => `;${enc(k)}=${enc(v)}`)
          .join("");
      } else {
        result = `;${enc(name)}=${enc(leaf(value))}`;
      }
    } else {
      result = `;${enc(name)}=${simpleFalse()}`;
    }
  } else {
    result = explode ? simpleTrue() : simpleFalse();
  }
  if (result.length > maxUrlLength) {
    throw new RequestBuildError("Upstream URL is too long");
  }
  return result;
}

function buildPath(
  operation: CompiledOperation,
  values: Readonly<Record<string, unknown>>,
  maxUrlLength: number,
): string {
  const pathParameters = new Map(
    operation.parameters
      .filter((parameter) => parameter.in === "path")
      .map((parameter) => [parameter.name, parameter]),
  );
  const path = operation.path.replace(
    /\{([^{}]+)\}/g,
    (_match, name: string) => {
      const parameter = pathParameters.get(name);
      if (parameter === undefined) {
        throw new RequestBuildError(
          "Operation path has an undeclared parameter",
        );
      }
      if (!Object.hasOwn(values, name) || values[name] === undefined) {
        throw new RequestBuildError("Path parameter is missing");
      }
      let encoded: string;
      try {
        encoded = serializePathParameter(
          parameter,
          values[name],
          name,
          maxUrlLength,
        );
      } catch (error) {
        if (error instanceof RequestBuildError) throw error;
        throw new RequestBuildError("Path parameter could not be encoded", {
          cause: error,
        });
      }
      if (encoded.length > maxUrlLength) {
        throw new RequestBuildError("Upstream URL is too long");
      }
      return encoded;
    },
  );
  if (path.includes("{") || path.includes("}")) {
    throw new RequestBuildError("Operation path has an unfilled parameter");
  }
  if (path.includes("\\") || hasControlCharacter(path)) {
    throw new RequestBuildError("Operation path contains invalid characters");
  }
  // URL parsing normalizes literal or percent-encoded dot segments. Reject
  // them so a path parameter cannot walk out of the declared operation path.
  for (const segment of path.split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new RequestBuildError("Operation path has invalid encoding");
    }
    if (decoded === "." || decoded === "..") {
      throw new RequestBuildError("Operation path contains a dot segment");
    }
  }
  return path;
}

function serializeLeaf(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  throw new RequestBuildError("Parameter must be a string, number, or boolean");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Flatten a record to [key, leaf] pairs (one level; deeper nesting via deepObject). */
function flattenRecord(
  value: Record<string, unknown>,
): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(value)) {
    entries.push([k, serializeLeaf(v)]);
  }
  return entries;
}

function appendQuery(
  url: URL,
  parameter: { name: string; style?: string; explode?: boolean },
  value: unknown,
  maxUrlLength: number,
): void {
  const name = parameter.name;
  if (name.length > maxUrlLength) {
    throw new RequestBuildError("Upstream URL is too long");
  }
  const appendOnce = (key: string, serialized: string): void => {
    if (serialized.length > maxUrlLength || key.length > maxUrlLength) {
      throw new RequestBuildError("Upstream URL is too long");
    }
    url.searchParams.append(key, serialized);
    if (url.href.length > maxUrlLength) {
      throw new RequestBuildError("Upstream URL is too long");
    }
  };
  const style = parameter.style ?? "form";
  // Default explode: form/deepObject => true, others => false.
  const explode =
    parameter.explode ??
    (style === "form" || style === "deepObject" ? true : false);

  if (style === "deepObject") {
    if (!isPlainRecord(value)) {
      throw new RequestBuildError("deepObject parameter must be an object");
    }
    const walk = (prefix: string, record: Record<string, unknown>): void => {
      for (const [k, v] of Object.entries(record)) {
        if (isPlainRecord(v)) {
          walk(`${prefix}[${k}]`, v);
        } else if (Array.isArray(v)) {
          for (const item of v)
            appendOnce(`${prefix}[${k}]`, serializeLeaf(item));
        } else {
          appendOnce(`${prefix}[${k}]`, serializeLeaf(v));
        }
      }
    };
    walk(name, value);
    return;
  }

  if (style === "spaceDelimited" || style === "pipeDelimited") {
    const delim = style === "spaceDelimited" ? " " : "|";
    if (isPlainRecord(value)) {
      const flat: string[] = [];
      for (const [k, v] of flattenRecord(value)) flat.push(k, v);
      appendOnce(name, flat.join(delim));
      return;
    }
    if (Array.isArray(value)) {
      appendOnce(name, value.map((item) => serializeLeaf(item)).join(delim));
      return;
    }
    appendOnce(name, serializeLeaf(value));
    return;
  }

  // form (default)
  if (explode) {
    if (isPlainRecord(value)) {
      for (const [k, v] of Object.entries(value)) {
        appendOnce(k, serializeLeaf(v));
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) appendOnce(name, serializeLeaf(item));
      return;
    }
    appendOnce(name, serializeLeaf(value));
    return;
  }
  // form explode=false: single parameter, comma-joined.
  if (isPlainRecord(value)) {
    const flat: string[] = [];
    for (const [k, v] of flattenRecord(value)) flat.push(k, v);
    appendOnce(name, flat.join(","));
    return;
  }
  if (Array.isArray(value)) {
    appendOnce(name, value.map((item) => serializeLeaf(item)).join(","));
    return;
  }
  appendOnce(name, serializeLeaf(value));
}

function serializePrimitive(
  value: unknown,
  location: "path" | "query",
): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  throw new RequestBuildError(
    `${location === "path" ? "Path" : "Query"} parameter must be a string, number, or boolean`,
  );
}

function serializeHeader(
  value: unknown,
  parameter?: { style?: string; explode?: boolean },
): string {
  if (Array.isArray(value)) {
    const parts: string[] = [];
    let length = 0;
    for (const item of value) {
      const part = serializePrimitive(item, "query");
      length += part.length + 1;
      if (length > MAX_REQUEST_HEADER_BYTES) {
        throw new RequestBuildError("Header value exceeded the size limit");
      }
      parts.push(part);
    }
    return assertHeaderValue(parts.join(","));
  }
  if (isPlainRecord(value)) {
    const explode = parameter?.explode ?? false;
    if (explode) {
      return assertHeaderValue(
        flattenRecord(value)
          .map(([k, v]) => `${k}=${v}`)
          .join(","),
      );
    }
    const flat: string[] = [];
    for (const [k, v] of flattenRecord(value)) flat.push(k, v);
    return assertHeaderValue(flat.join(","));
  }
  return assertHeaderValue(serializePrimitive(value, "query"));
}

function assertHeaderValue(value: string): string {
  if (value.length > MAX_REQUEST_HEADER_BYTES) {
    throw new RequestBuildError("Header value exceeded the size limit");
  }
  if (hasControlCharacter(value)) {
    throw new RequestBuildError("Header value contains control characters");
  }
  return value;
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function validateCredentialName(
  name: string,
  location: "header" | "query" | "cookie",
): void {
  if (typeof name !== "string" || !HEADER_NAME.test(name)) {
    throw new RequestBuildError(
      `Credential ${location} name '${name}' is invalid`,
    );
  }
  const lower = name.toLowerCase();
  if (location === "header" && RESERVED_REQUEST_HEADERS.has(lower)) {
    throw new RequestBuildError(`Credential header name '${name}' is reserved`);
  }
  if (
    lower === "__proto__" ||
    lower === "prototype" ||
    lower === "constructor"
  ) {
    throw new RequestBuildError(
      `Credential ${location} name '${name}' is reserved`,
    );
  }
}

function deleteHeaderCaseInsensitive(
  headers: Record<string, string>,
  name: string,
): void {
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      delete headers[key];
    }
  }
}

function injectCookie(
  headers: Record<string, string>,
  name: string,
  value: string,
): void {
  assertHeaderValue(value);
  if (value.includes(";") || value.includes("\r") || value.includes("\n")) {
    throw new RequestBuildError("Cookie value contains invalid characters");
  }
  const cookiePair = `${name}=${value}`;
  const prev = headers["cookie"];
  if (!prev) {
    headers["cookie"] = cookiePair;
    return;
  }
  const parts = prev
    .split(";")
    .map((p) => p.trim())
    .filter((p) => {
      const eqIdx = p.indexOf("=");
      const existingName = eqIdx === -1 ? p : p.slice(0, eqIdx);
      return existingName.toLowerCase() !== name.toLowerCase();
    });
  parts.push(cookiePair);
  headers["cookie"] = parts.join("; ");
}

function serializeCookieValue(value: unknown, parameterName: string): string {
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      parts.push(serializeCookiePrimitive(item, parameterName));
    }
    return parts.join(",");
  }
  if (typeof value === "object" && value !== null) {
    const parts: string[] = [];
    for (const [key, val] of Object.entries(value)) {
      if (val === undefined) continue;
      parts.push(serializeCookiePrimitive(key, parameterName));
      parts.push(serializeCookiePrimitive(val, parameterName));
    }
    return parts.join(",");
  }
  return serializeCookiePrimitive(value, parameterName);
}

function serializeCookiePrimitive(
  value: unknown,
  parameterName: string,
): string {
  let serialized: string;
  if (typeof value === "string") {
    serialized = value;
  } else if (typeof value === "number" && Number.isFinite(value)) {
    serialized = String(value);
  } else if (typeof value === "boolean") {
    serialized = value ? "true" : "false";
  } else {
    throw new RequestBuildError(
      `Cookie parameter '${parameterName}' must be a string, number, or boolean`,
    );
  }
  if (serialized.length > MAX_REQUEST_HEADER_BYTES) {
    throw new RequestBuildError("Cookie value exceeded the size limit");
  }
  if (
    hasControlCharacter(serialized) ||
    serialized.includes(";") ||
    serialized.includes("\r") ||
    serialized.includes("\n")
  ) {
    throw new RequestBuildError(
      `Cookie parameter '${parameterName}' contains invalid characters`,
    );
  }
  return serialized;
}

function resolveRequestBodyKind(
  mediaTypeOrRequestBody: string | CompiledRequestBody,
): RequestBodyKind {
  if (
    typeof mediaTypeOrRequestBody === "object" &&
    mediaTypeOrRequestBody !== null
  ) {
    if (mediaTypeOrRequestBody.kind) return mediaTypeOrRequestBody.kind;
    return resolveRequestBodyKind(mediaTypeOrRequestBody.mediaType);
  }
  const [rawPart] = (mediaTypeOrRequestBody as string).toLowerCase().split(";");
  const mt = (rawPart ?? "").trim();
  if (mt === "application/x-www-form-urlencoded") return "form-urlencoded";
  if (mt === "multipart/form-data") return "multipart";
  return "json";
}

export function serializeFormUrlEncoded(
  body: unknown,
  encodings?: Readonly<
    Record<string, { contentType?: string; style?: string; explode?: boolean }>
  >,
  maxRequestBytes = DEFAULT_MAX_REQUEST_BYTES,
): Uint8Array {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new RequestBuildError(
      "Request body must be an object for application/x-www-form-urlencoded",
    );
  }

  const pairs: string[] = [];

  for (const [key, val] of Object.entries(body)) {
    if (val === undefined) continue;
    if (key === "__proto__" || key === "prototype" || key === "constructor") {
      continue;
    }

    const encoding = encodings?.[key];
    const explode = encoding?.explode ?? true;

    if (Array.isArray(val)) {
      if (explode) {
        for (const item of val) {
          if (item === undefined) continue;
          pairs.push(
            `${encodeURIComponent(key)}=${encodeURIComponent(serializeFormPrimitive(item))}`,
          );
        }
      } else {
        const serializedItems = val.map((item) =>
          encodeURIComponent(serializeFormPrimitive(item)),
        );
        pairs.push(`${encodeURIComponent(key)}=${serializedItems.join(",")}`);
      }
    } else if (typeof val === "object" && val !== null) {
      if (explode) {
        for (const [subKey, subVal] of Object.entries(val)) {
          if (subVal === undefined) continue;
          if (
            subKey === "__proto__" ||
            subKey === "prototype" ||
            subKey === "constructor"
          ) {
            continue;
          }
          pairs.push(
            `${encodeURIComponent(subKey)}=${encodeURIComponent(serializeFormPrimitive(subVal))}`,
          );
        }
      } else {
        const subParts: string[] = [];
        for (const [subKey, subVal] of Object.entries(val)) {
          if (subVal === undefined) continue;
          if (
            subKey === "__proto__" ||
            subKey === "prototype" ||
            subKey === "constructor"
          ) {
            continue;
          }
          subParts.push(encodeURIComponent(subKey));
          subParts.push(encodeURIComponent(serializeFormPrimitive(subVal)));
        }
        pairs.push(`${encodeURIComponent(key)}=${subParts.join(",")}`);
      }
    } else {
      pairs.push(
        `${encodeURIComponent(key)}=${encodeURIComponent(serializeFormPrimitive(val))}`,
      );
    }
  }

  const serialized = pairs.join("&");
  const bytes = new TextEncoder().encode(serialized);
  if (bytes.byteLength > maxRequestBytes) {
    throw new RequestBuildError("Request body exceeded the size limit");
  }
  return bytes;
}

function serializeFormPrimitive(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value === null) return "";
  throw new RequestBuildError(
    "Form URL-encoded values must be primitives (string, number, boolean, or null)",
  );
}

export interface SerializedMultipartBody {
  body: Uint8Array;
  contentType: string;
}

export function serializeMultipartFormData(
  body: unknown,
  encodings?: Readonly<
    Record<string, { contentType?: string; style?: string; explode?: boolean }>
  >,
  maxMultipartPartBytes = DEFAULT_MAX_MULTIPART_PART_BYTES,
  maxRequestBytes = DEFAULT_MAX_REQUEST_BYTES,
  boundaryOverride?: string,
): SerializedMultipartBody {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new RequestBuildError(
      "Request body must be an object for multipart/form-data",
    );
  }

  const boundary =
    boundaryOverride ?? `----ChainMcpBoundary${randomUUID().replace(/-/g, "")}`;

  if (
    boundary.includes("\r") ||
    boundary.includes("\n") ||
    hasControlCharacter(boundary)
  ) {
    throw new RequestBuildError("Multipart boundary is invalid");
  }

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  for (const [key, val] of Object.entries(body)) {
    if (val === undefined) continue;
    if (key === "__proto__" || key === "prototype" || key === "constructor") {
      continue;
    }
    if (key.includes("\r") || key.includes("\n") || key.includes('"')) {
      throw new RequestBuildError(
        `Multipart part name '${key}' contains invalid characters`,
      );
    }

    const encoding = encodings?.[key];
    let filename: string | undefined;
    let contentType: string | undefined = encoding?.contentType;
    let partBytes: Uint8Array;

    if (val instanceof Uint8Array) {
      partBytes = val;
      contentType = contentType ?? "application/octet-stream";
    } else if (
      typeof val === "object" &&
      val !== null &&
      ("content" in val || "data" in val)
    ) {
      const fileObj = val as {
        filename?: unknown;
        contentType?: unknown;
        content?: unknown;
        data?: unknown;
        encoding?: unknown;
      };
      if (typeof fileObj.filename === "string") {
        if (
          fileObj.filename.includes("\r") ||
          fileObj.filename.includes("\n") ||
          fileObj.filename.includes('"')
        ) {
          throw new RequestBuildError(
            "Multipart filename contains invalid characters",
          );
        }
        filename = fileObj.filename;
      }
      if (typeof fileObj.contentType === "string") {
        contentType = fileObj.contentType;
      } else if (contentType === undefined) {
        contentType = "application/octet-stream";
      }
      const rawData = fileObj.content ?? fileObj.data;
      if (rawData instanceof Uint8Array) {
        partBytes = rawData;
      } else if (typeof rawData === "string") {
        if (fileObj.encoding === "base64") {
          partBytes = Buffer.from(rawData, "base64");
        } else {
          partBytes = encoder.encode(rawData);
        }
      } else {
        throw new RequestBuildError(
          `Multipart part '${key}' content must be a string or Uint8Array`,
        );
      }
    } else if (typeof val === "object" && val !== null) {
      contentType = contentType ?? "application/json";
      try {
        const jsonStr = JSON.stringify(val);
        partBytes = encoder.encode(jsonStr);
      } catch {
        throw new RequestBuildError(
          `Multipart part '${key}' JSON could not be serialized`,
        );
      }
    } else if (
      typeof val === "string" ||
      typeof val === "number" ||
      typeof val === "boolean"
    ) {
      partBytes = encoder.encode(String(val));
    } else {
      throw new RequestBuildError(
        `Multipart part '${key}' has an unsupported value type`,
      );
    }

    if (contentType !== undefined) {
      if (
        hasControlCharacter(contentType) ||
        contentType.includes("\r") ||
        contentType.includes("\n")
      ) {
        throw new RequestBuildError(
          `Multipart part '${key}' Content-Type contains invalid characters`,
        );
      }
    }

    if (partBytes.byteLength > maxMultipartPartBytes) {
      throw new RequestBuildError(
        `Multipart part '${key}' exceeded the size limit`,
      );
    }

    let partHeader = `--${boundary}\r\nContent-Disposition: form-data; name="${key}"`;
    if (filename !== undefined) {
      partHeader += `; filename="${filename}"`;
    }
    if (contentType !== undefined) {
      partHeader += `\r\nContent-Type: ${contentType}`;
    }
    partHeader += "\r\n\r\n";

    const headerBytes = encoder.encode(partHeader);
    const crlfBytes = encoder.encode("\r\n");

    totalBytes +=
      headerBytes.byteLength + partBytes.byteLength + crlfBytes.byteLength;
    if (totalBytes > maxRequestBytes) {
      throw new RequestBuildError("Request body exceeded the size limit");
    }

    chunks.push(headerBytes, partBytes, crlfBytes);
  }

  const closingBoundaryBytes = encoder.encode(`--${boundary}--\r\n`);
  totalBytes += closingBoundaryBytes.byteLength;
  if (totalBytes > maxRequestBytes) {
    throw new RequestBuildError("Request body exceeded the size limit");
  }
  chunks.push(closingBoundaryBytes);

  return {
    body: concatUint8Arrays(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function concatUint8Arrays(arrays: readonly Uint8Array[]): Uint8Array {
  let totalLength = 0;
  for (const arr of arrays) {
    totalLength += arr.byteLength;
  }
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const arr of arrays) {
    result.set(arr, offset);
    offset += arr.byteLength;
  }
  return result;
}

function valueOf(
  values: Readonly<Record<string, unknown>>,
  name: string,
): unknown {
  return values[name];
}

function redirectRequest(
  method: string,
  status: number,
): { method: string; dropBody: boolean } {
  if (status === 303 && method !== "GET" && method !== "HEAD") {
    return { method: "GET", dropBody: true };
  }
  if ((status === 301 || status === 302) && method === "POST") {
    return { method: "GET", dropBody: true };
  }
  return { method, dropBody: false };
}

function withoutHeaders(
  headers: Readonly<Record<string, string>>,
  names: readonly string[],
): Record<string, string> {
  const blocked = new Set(names.map((name) => name.toLowerCase()));
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !blocked.has(name.toLowerCase()),
    ),
  );
}

function parseJsonResponse(response: UpstreamTransportResponse): unknown {
  if (response.body.byteLength === 0) return null;
  const contentType = headerValue(response.headers, "content-type");
  const base = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  const json =
    base === "application/json" ||
    (base.startsWith("application/") && base.endsWith("+json"));
  if (!json) {
    throw new UnsupportedResponseError(
      "Upstream response is not a JSON media type",
    );
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(response.body);
  } catch (error) {
    throw new InvalidResponseError("Upstream response is not valid UTF-8", {
      cause: error,
    });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new InvalidResponseError("Upstream response is not valid JSON", {
      cause: error,
    });
  }
}

function findMatchingResponse(
  responses: readonly CompiledResponse[] | undefined,
  status: number,
): CompiledResponse | undefined {
  if (!responses || responses.length === 0) return undefined;
  const statusStr = String(status);
  // 1. Exact status code match (e.g. "200")
  const exact = responses.find((r) => r.status === statusStr);
  if (exact) return exact;

  // 2. Status range match (e.g. "2XX" or "2xx")
  const prefix = statusStr.charAt(0);
  const range = responses.find((r) => {
    const s = r.status.toUpperCase();
    return s.length === 3 && s.startsWith(prefix) && s.slice(1) === "XX";
  });
  if (range) return range;

  // 3. Fallback to "default"
  return responses.find((r) => r.status.toLowerCase() === "default");
}

function validateUpstreamResponse(
  operation: CompiledOperation,
  status: number,
  body: unknown,
  settings: NormalizedExecutorOptions,
): void {
  const matchingResponse = findMatchingResponse(operation.responses, status);
  if (!matchingResponse?.schema) return;

  const validation = validateJsonSchema(matchingResponse.schema, body);
  if (validation.valid) return;

  const issuesSummary = validation.issues.join("; ");
  if (settings.validateResponses === "enforce") {
    // Redact response body in errors: never include raw body in message or error
    throw new InvalidResponseError(
      `Upstream response for tool '${operation.name}' (status ${status}) violated response schema: ${issuesSummary}`,
    );
  }

  // settings.validateResponses === "warn"
  if (settings.logger) {
    try {
      settings.logger.warn(
        `Upstream response for tool '${operation.name}' (status ${status}) did not match response schema: ${issuesSummary}`,
        {
          toolName: operation.name,
          status,
          issues: validation.issues,
        },
      );
      if (typeof settings.logger.audit === "function") {
        settings.logger.audit(
          `Upstream response validation warning for tool '${operation.name}'`,
          {
            toolName: operation.name,
            status,
            issues: validation.issues,
          },
        );
      }
    } catch {
      // Logger failures must never alter execution
    }
  }
}

function headerValue(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue;
    return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error("Aborted"));
  }
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const onAbort = (): void => {
      reject(signal.reason ?? new Error("Aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function mapExecutionError(
  error: unknown,
  stop: StopSignal,
  parent: AbortSignal | undefined,
): RuntimeError {
  if (error instanceof RuntimeError) return error;
  if (stop.timedOut()) {
    return new RuntimeError("UPSTREAM_TIMEOUT", "Upstream request timed out", {
      cause: error,
    });
  }
  if (parent?.aborted) {
    return new RuntimeError("CANCELLED", "Tool call was cancelled", {
      cause: error,
    });
  }
  if (error instanceof DestinationPolicyError) {
    return new RuntimeError(
      "UPSTREAM_FAILURE",
      "Upstream destination is not permitted",
      { cause: error },
    );
  }
  if (error instanceof UpstreamStatusError) {
    return new RuntimeError("UPSTREAM_FAILURE", error.message, {
      cause: error,
    });
  }
  if (error instanceof ResponseTooLargeError) {
    return new RuntimeError(
      "UPSTREAM_FAILURE",
      "Upstream response exceeded the size limit",
      { cause: error },
    );
  }
  if (error instanceof RedirectLimitError) {
    return new RuntimeError("UPSTREAM_FAILURE", error.message, {
      cause: error,
    });
  }
  if (error instanceof UnsupportedResponseError) {
    return new RuntimeError("UPSTREAM_FAILURE", error.message, {
      cause: error,
    });
  }
  if (error instanceof InvalidResponseError) {
    return new RuntimeError(
      "UPSTREAM_FAILURE",
      "Upstream response was invalid",
      {
        cause: error,
      },
    );
  }
  if (error instanceof RequestBuildError) {
    return new RuntimeError(
      "UPSTREAM_FAILURE",
      "Upstream request could not be constructed",
      { cause: error },
    );
  }
  return new RuntimeError("UPSTREAM_FAILURE", "Upstream request failed", {
    cause: error,
  });
}

function boundedInteger(
  name: string,
  value: number | undefined,
  fallback: number,
  maximum: number,
  minimum = 1,
): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new TypeError(
      `Executor option '${name}' must be an integer between ${minimum} and ${maximum}`,
    );
  }
  return value;
}
