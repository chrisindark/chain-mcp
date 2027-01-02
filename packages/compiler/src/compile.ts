import {
  auditInputSchema,
  type JsonSchema,
  type OperationPolicy,
} from "@chainmcp/core";

import {
  isPlainObject,
  parseOpenApiSource,
  pointer,
  stableStringify,
  hashWithPrefix,
  DEFAULT_MAX_SOURCE_BYTES,
  MAX_SOURCE_BYTES_LIMIT,
} from "./document.js";
import {
  MAX_TOOL_DESCRIPTION_LENGTH,
  createToolDescription,
  createToolName,
  type ToolNameState,
} from "./names.js";
import { resolveObjectReference } from "./refs.js";
import { translateInputSchema, translateOutputSchema } from "./schema.js";
import {
  buildAuthenticationPolicy,
  parseSecurityRequirements,
  parseSecuritySchemes,
} from "./security.js";
import type {
  AuthHeaderPolicy,
  CompileDiff,
  CompileDiagnostic,
  CompileManifest,
  CompileOptions,
  CompileResult,
  CompiledEncoding,
  CompiledOperation,
  CompiledServer,
  CompiledResponse,
  CompiledSecurityScheme,
  ContractCompiler,
  HttpMethod,
  ManifestToolEntry,
  OpenApiVersion,
  RequestBodyKind,
  SecurityRequirement,
} from "./types.js";

export const COMPILER_VERSION = "0.1.0";
export const DEFAULT_MAX_REF_DEPTH = 32;
export const MAX_REF_DEPTH_LIMIT = 128;
export const DEFAULT_MAX_OPERATIONS = 1_000;
export const MAX_OPERATIONS_LIMIT = 10_000;

const HTTP_METHODS: readonly HttpMethod[] = [
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
];

const PATH_ITEM_KEYS = new Set<string>([
  ...HTTP_METHODS,
  "summary",
  "description",
  "servers",
  "parameters",
]);

const OPERATION_KEYS = new Set<string>([
  "operationId",
  "summary",
  "description",
  "parameters",
  "requestBody",
  "responses",
  "security",
  "deprecated",
  "tags",
  "externalDocs",
  "servers",
  "callbacks",
]);

const PARAMETER_LOCATIONS = new Set(["path", "query", "header", "cookie"]);

const COOKIE_NAME_TOKEN = /^[!#$%&'*+\-.^_`|~0-9a-zA-Z]+$/;

const PARAMETER_KEYS = new Set<string>([
  "name",
  "in",
  "description",
  "required",
  "deprecated",
  "allowEmptyValue",
  "style",
  "explode",
  "allowReserved",
  "schema",
  "example",
  "examples",
  "content",
]);

const RESPONSE_KEYS = new Set(["description", "headers", "links", "content"]);

/**
 * Header inputs that control upstream transport/framing. These can never be
 * MCP tool arguments and remain hard errors.
 */
const TRANSPORT_HEADER_PARAMETERS = new Set([
  "accept",
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "cookie",
  "expect",
  "host",
  "proxy-connection",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "user-agent",
]);

const CREDENTIAL_HEADER_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "x-api-key",
  "api-key",
  "x-admin-key",
  "admin-key",
  "x-auth-token",
  "x-access-token",
  "x-session-token",
  "x-service-key",
  "x-secret-key",
]);

const CREDENTIAL_HEADER_PATTERN =
  /^(?:x-)?(?:[a-z0-9]+[-_])*(?:api|admin|auth|access|session|bearer|secret|service)[-_](?:key|token)$/;

function matchingHeaderSecuritySchemes(
  headerName: string,
  schemes: Readonly<Record<string, CompiledSecurityScheme>>,
): string[] {
  const lower = headerName.toLowerCase();
  const matched: string[] = [];
  for (const [name, scheme] of Object.entries(schemes)) {
    if (
      scheme.type === "apiKey" &&
      scheme.parameterLocation === "header" &&
      scheme.parameterName?.toLowerCase() === lower
    ) {
      matched.push(name);
    } else if (
      scheme.type === "http" &&
      lower === "authorization" &&
      (scheme.scheme?.toLowerCase() === "bearer" ||
        scheme.scheme?.toLowerCase() === "basic")
    ) {
      matched.push(name);
    }
  }
  return matched.sort(compareCodeUnits);
}

function isCredentialHeaderParameter(
  headerName: string,
  schemes: Readonly<Record<string, CompiledSecurityScheme>>,
): boolean {
  const lower = headerName.toLowerCase();
  return (
    CREDENTIAL_HEADER_NAMES.has(lower) ||
    CREDENTIAL_HEADER_PATTERN.test(lower) ||
    matchingHeaderSecuritySchemes(headerName, schemes).length > 0
  );
}

function inferHeaderSecurityScheme(
  headerName: string,
  schemes: Record<string, CompiledSecurityScheme>,
): string {
  let baseName = headerName;
  if (Object.hasOwn(schemes, baseName)) baseName = `${headerName}Header`;
  let name = baseName;
  let suffix = 2;
  while (Object.hasOwn(schemes, name)) {
    name = `${baseName}${suffix}`;
    suffix += 1;
  }
  schemes[name] =
    headerName.toLowerCase() === "authorization"
      ? {
          name,
          type: "http",
          scheme: "bearer",
          description: `Inferred from Authorization header parameter`,
        }
      : {
          name,
          type: "apiKey",
          parameterName: headerName,
          parameterLocation: "header",
          description: `Inferred from ${headerName} header parameter`,
        };
  return name;
}

interface NormalizedOptions {
  strict: boolean;
  includeDeprecated: boolean;
  maxSourceBytes: number;
  maxRefDepth: number;
  maxOperations: number;
  externalDocuments: Record<string, Record<string, unknown>>;
  authHeaderPolicy: AuthHeaderPolicy;
}

interface ParameterInfo {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  schema: JsonSchema;
  required: boolean;
  style?: string;
  explode?: boolean;
  description?: string;
  location: string;
}

interface InternalRequestBody {
  schema: JsonSchema;
  mediaType: string;
  required: boolean;
  kind: RequestBodyKind;
  encodings?: Record<string, CompiledEncoding>;
  description?: string;
}

export class OpenApiCompiler implements ContractCompiler {
  async compile(
    source: string,
    options: CompileOptions = {},
  ): Promise<CompileResult> {
    return compileOpenApi(source, options);
  }
}

export function compileOpenApi(
  source: string,
  options: CompileOptions = {},
): CompileResult {
  if (typeof source !== "string") {
    throw new TypeError("OpenAPI source must be a string");
  }
  const settings = normalizeOptions(options);
  const parsed = parseOpenApiSource(source, settings.maxSourceBytes);
  const diagnostics: CompileDiagnostic[] = [...parsed.diagnostics];
  const sourceHash = parsed.sourceHash;

  if (parsed.document === undefined) {
    return buildResult({
      tools: [],
      diagnostics,
      securitySchemes: {},
      sourceHash,
      contractRevision: hashWithPrefix(
        `chainmcp:openapi:${COMPILER_VERSION}:unparsed:${sourceHash}`,
      ),
      openapiVersion: "unknown",
    });
  }

  const document = parsed.document;
  const contractRevision = hashWithPrefix(
    `chainmcp:openapi:${COMPILER_VERSION}\n${stableStringify(document)}`,
  );

  const version = readOpenApiVersion(document, diagnostics);
  validateInfo(document, diagnostics);
  const paths = document.paths;
  if (!isPlainObject(paths)) {
    diagnostics.push({
      severity: "error",
      code: "DOCUMENT_INVALID",
      message: "OpenAPI 'paths' must be an object",
      location: "#/paths",
    });
  }

  if (version === undefined || !isPlainObject(paths)) {
    return buildResult({
      tools: [],
      diagnostics,
      securitySchemes: {},
      sourceHash,
      contractRevision,
      openapiVersion: version ?? "unknown",
    });
  }

  const securitySchemes: Record<string, CompiledSecurityScheme> = {
    ...parseSecuritySchemes(document, version, diagnostics, {
      strict: settings.strict,
    }),
  };
  const documentServers = parseServersField(
    document.servers,
    diagnostics,
    "#/servers",
  );
  void documentServers;
  if (documentServers === null) {
    return buildResult({
      tools: [],
      diagnostics,
      securitySchemes,
      sourceHash,
      contractRevision,
      openapiVersion: version,
    });
  }
  let globalSecurity: readonly SecurityRequirement[] = [];
  if (Object.hasOwn(document, "security")) {
    const parsedGlobalSecurity = parseSecurityRequirements(
      document.security,
      securitySchemes,
      diagnostics,
      "#/security",
    );
    if (parsedGlobalSecurity === undefined) {
      // Every operation inherits global security. Emitting tools after a
      // global requirement failed to parse would silently drop authentication.
      return buildResult({
        tools: [],
        diagnostics,
        securitySchemes,
        sourceHash,
        contractRevision,
        openapiVersion: version,
      });
    }
    globalSecurity = parsedGlobalSecurity;
  }

  const tools: CompiledOperation[] = [];
  const nameState: ToolNameState = { used: new Set<string>() };
  const toolsByPath = Object.keys(paths).sort();
  let operationCount = 0;
  let limitReported = false;

  outer: for (const path of toolsByPath) {
    if (path.startsWith("x-")) continue;
    const pathLocation = pointer("paths", path);
    if (!path.startsWith("/")) {
      diagnostics.push({
        severity: "error",
        code: "PATH_INVALID",
        message: `Path '${path}' must start with '/'`,
        location: pathLocation,
      });
      continue;
    }
    const rawPathItem = paths[path];
    const pathItem = resolveObjectReference(
      rawPathItem,
      document,
      diagnostics,
      pathLocation,
    );
    if (pathItem === undefined) continue;

    let invalidPathItem = false;
    for (const key of Object.keys(pathItem)) {
      if (PATH_ITEM_KEYS.has(key) || key.startsWith("x-")) continue;
      diagnostics.push({
        severity: "error",
        code: "PATH_INVALID",
        message: `Unsupported path-item field '${key}'`,
        location: pathLocation,
      });
      invalidPathItem = true;
    }
    if (invalidPathItem) continue;

    const pathItemStart = diagnostics.length;

    const pathItemServers = parseServersField(
      (pathItem as Record<string, unknown>).servers,
      diagnostics,
      pointer("paths", path, "servers"),
    );
    if (pathItemServers === null) continue;

    const pathParameterStart = diagnostics.length;
    const pathParameters = collectParameters(
      pathItem.parameters,
      document,
      version,
      settings,
      diagnostics,
      pointer("paths", path, "parameters"),
      `paths ${path}`,
    );
    const pathParametersValid = !hasError(diagnostics, pathParameterStart);
    const pathItemWarnings = diagnostics
      .slice(pathItemStart)
      .filter((d) => d.severity === "warning");

    for (const method of HTTP_METHODS) {
      if (!Object.hasOwn(pathItem, method)) continue;
      operationCount += 1;
      if (operationCount > settings.maxOperations) {
        if (!limitReported) {
          diagnostics.push({
            severity: "error",
            code: "OPERATION_LIMIT_EXCEEDED",
            message: `Document exceeds the maximum of ${settings.maxOperations} operations`,
            location: pathLocation,
          });
          limitReported = true;
        }
        break outer;
      }

      const operationLocation = pointer("paths", path, method);
      const compiled = compileOperation({
        rawOperation: pathItem[method],
        path,
        method,
        operationLocation,
        document,
        version,
        settings,
        diagnostics,
        nameState,
        pathParameters,
        pathParametersValid,
        pathItemWarnings,
        securitySchemes,
        globalSecurity,
        globalSecurityLocation: "#/security",
        pathItemServers: pathItemServers ?? undefined,
      });
      if (compiled !== undefined) tools.push(compiled);
    }
  }

  return buildResult({
    tools,
    diagnostics,
    securitySchemes,
    sourceHash,
    contractRevision,
    openapiVersion: version,
  });
}

export function diffManifests(
  previous: CompileManifest,
  next: CompileManifest,
): CompileDiff {
  if (
    !isPlainObject(previous) ||
    !isPlainObject(next) ||
    previous.manifestVersion !== 1 ||
    next.manifestVersion !== 1 ||
    !Array.isArray(previous.tools) ||
    !Array.isArray(next.tools)
  ) {
    throw new TypeError("Both manifests must be version 1 manifests");
  }
  const before = new Map(previous.tools.map((tool) => [tool.name, tool.hash]));
  const after = new Map(next.tools.map((tool) => [tool.name, tool.hash]));
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  const unchanged: string[] = [];

  for (const [name, hash] of after) {
    const previousHash = before.get(name);
    if (previousHash === undefined) added.push(name);
    else if (previousHash === hash) unchanged.push(name);
    else changed.push(name);
  }
  for (const name of before.keys()) {
    if (!after.has(name)) removed.push(name);
  }

  return {
    added: added.sort(),
    removed: removed.sort(),
    changed: changed.sort(),
    unchanged: unchanged.sort(),
  };
}

interface CompileOperationArguments {
  rawOperation: unknown;
  path: string;
  method: HttpMethod;
  operationLocation: string;
  document: Record<string, unknown>;
  version: OpenApiVersion;
  settings: NormalizedOptions;
  diagnostics: CompileDiagnostic[];
  nameState: ToolNameState;
  pathParameters: ReadonlyMap<string, ParameterInfo> | undefined;
  pathParametersValid: boolean;
  pathItemWarnings: readonly CompileDiagnostic[];
  securitySchemes: Record<string, CompiledSecurityScheme>;
  globalSecurity: readonly SecurityRequirement[];
  globalSecurityLocation: string;
  pathItemServers?: readonly CompiledServer[] | undefined;
}

function compileOperation(
  arguments_: CompileOperationArguments,
): CompiledOperation | undefined {
  const {
    rawOperation,
    path,
    method,
    operationLocation,
    document,
    version,
    settings,
    diagnostics,
    nameState,
    pathParameters,
    pathParametersValid,
    pathItemWarnings,
    securitySchemes,
    globalSecurity,
    globalSecurityLocation,
    pathItemServers,
  } = arguments_;
  const operationStart = diagnostics.length;

  if (!isPlainObject(rawOperation)) {
    diagnostics.push({
      severity: "error",
      code: "OPERATION_INVALID",
      message: "Operation must be an object",
      location: operationLocation,
    });
    return undefined;
  }

  for (const key of Object.keys(rawOperation)) {
    if (OPERATION_KEYS.has(key) || key.startsWith("x-")) continue;
    diagnostics.push({
      severity: "error",
      code: "OPERATION_INVALID",
      message: `Unsupported operation field '${key}'`,
      location: operationLocation,
    });
  }

  const operationServers = parseServersField(
    (rawOperation as Record<string, unknown>).servers,
    diagnostics,
    pointer("paths", path, method, "servers"),
  );
  if (operationServers === null) return undefined;

  if (Object.hasOwn(rawOperation, "callbacks")) {
    diagnostics.push({
      severity: settings.strict ? "error" : "warning",
      code: "UNSUPPORTED_CALLBACKS",
      message:
        "Operation 'callbacks' (inbound webhooks) are not supported. Remove the callbacks declaration or set strict: false to ignore with a warning",
      location: pointer("paths", path, method, "callbacks"),
    });
    if (settings.strict) return undefined;
  }

  let deprecated = false;
  if (Object.hasOwn(rawOperation, "deprecated")) {
    if (typeof rawOperation.deprecated !== "boolean") {
      diagnostics.push({
        severity: "error",
        code: "OPERATION_INVALID",
        message: "Operation 'deprecated' must be a boolean",
        location: operationLocation,
      });
    } else {
      deprecated = rawOperation.deprecated;
    }
  }
  if (deprecated && !settings.includeDeprecated) {
    diagnostics.push({
      severity: "warning",
      code: "DEPRECATED_OPERATION",
      message:
        "Deprecated operation was excluded; set includeDeprecated to compile it",
      location: operationLocation,
    });
    return undefined;
  }

  if (!pathParametersValid) return undefined;

  const operationParameterStart = diagnostics.length;
  const operationParameters = collectParameters(
    rawOperation.parameters,
    document,
    version,
    settings,
    diagnostics,
    pointer("paths", path, method, "parameters"),
    `${method} ${path}`,
  );
  if (
    operationParameters === undefined ||
    hasError(diagnostics, operationParameterStart)
  ) {
    return undefined;
  }

  const merged = new Map(pathParameters ?? []);
  for (const [key, value] of operationParameters) merged.set(key, value);

  const explicitSecurity = Object.hasOwn(rawOperation, "security");
  const resolvedSecurity = resolveOperationSecurity(
    rawOperation,
    securitySchemes,
    globalSecurity,
    globalSecurityLocation,
    diagnostics,
    operationLocation,
  );
  if (resolvedSecurity === undefined) return undefined;
  let effectiveRequirements = resolvedSecurity.requirements;
  let effectiveSecurityLocation = resolvedSecurity.location;
  const canInferSecurity =
    settings.authHeaderPolicy === "map" &&
    !explicitSecurity &&
    globalSecurity.length === 0;
  const requiredCredentialSchemes = new Set<string>();
  const optionalCredentialSchemes = new Set<string>();

  const propertyEntries: Array<[string, JsonSchema]> = [];
  const propertyNames = new Set<string>();
  const required: string[] = [];
  const usableParameters: ParameterInfo[] = [];
  let credentialHeaderRejected = false;
  for (const parameter of [...merged.values()].sort((left, right) =>
    compareCodeUnits(left.name, right.name),
  )) {
    if (
      parameter.in === "header" &&
      isCredentialHeaderParameter(parameter.name, securitySchemes)
    ) {
      const matchedSchemes = matchingHeaderSecuritySchemes(
        parameter.name,
        securitySchemes,
      );
      if (settings.authHeaderPolicy === "reject") {
        diagnostics.push({
          severity: "error",
          code: "PARAMETER_UNSUPPORTED",
          message: `Header parameter '${parameter.name}' is transport- or credential-controlled and cannot be a tool input`,
          location: parameter.location,
        });
        credentialHeaderRejected = true;
        continue;
      }
      if (settings.authHeaderPolicy === "strip") {
        diagnostics.push({
          severity: "warning",
          code: "PARAMETER_UNSUPPORTED",
          message: `Credential header parameter '${parameter.name}' is transport- or credential-controlled and was stripped from tool inputs (authHeaderPolicy: strip)`,
          location: parameter.location,
        });
        continue;
      }
      if (!canInferSecurity) {
        diagnostics.push({
          severity: "warning",
          code: "PARAMETER_UNSUPPORTED",
          message: `Credential header parameter '${parameter.name}' is transport- or credential-controlled and was stripped from tool inputs; existing security requirements are unchanged`,
          location: parameter.location,
        });
        continue;
      }
      let mappedSchemes = matchedSchemes;
      if (mappedSchemes.length === 0) {
        const inferred = inferHeaderSecurityScheme(
          parameter.name,
          securitySchemes,
        );
        mappedSchemes = [inferred];
        diagnostics.push({
          severity: "warning",
          code: "PARAMETER_UNSUPPORTED",
          message: `Credential header parameter '${parameter.name}' is transport- or credential-controlled and was stripped from tool inputs; inferred security scheme '${inferred}'`,
          location: parameter.location,
        });
      } else {
        diagnostics.push({
          severity: "warning",
          code: "PARAMETER_UNSUPPORTED",
          message: `Credential header parameter '${parameter.name}' is transport- or credential-controlled and was stripped from tool inputs; mapped to security scheme${mappedSchemes.length === 1 ? "" : "s"} ${mappedSchemes.map((name) => `'${name}'`).join(", ")}`,
          location: parameter.location,
        });
      }
      if (parameter.required) {
        const first = mappedSchemes[0];
        if (first !== undefined) requiredCredentialSchemes.add(first);
      } else {
        for (const schemeName of mappedSchemes) {
          optionalCredentialSchemes.add(schemeName);
        }
      }
      continue;
    }
    if (propertyNames.has(parameter.name)) {
      diagnostics.push({
        severity: "error",
        code: "PARAMETER_DUPLICATE",
        message: `Parameters from different locations both map to input '${parameter.name}'`,
        location: operationLocation,
      });
      continue;
    }
    propertyNames.add(parameter.name);
    propertyEntries.push([
      parameter.name,
      withDescription(parameter.schema, parameter.description),
    ]);
    if (parameter.required) required.push(parameter.name);
    usableParameters.push(parameter);
  }
  if (credentialHeaderRejected) return undefined;

  if (
    canInferSecurity &&
    (requiredCredentialSchemes.size > 0 || optionalCredentialSchemes.size > 0)
  ) {
    const inferred: SecurityRequirement[] = [];
    if (requiredCredentialSchemes.size > 0) {
      inferred.push(
        Object.freeze(
          Object.fromEntries(
            [...requiredCredentialSchemes]
              .sort(compareCodeUnits)
              .map((name) => [name, []]),
          ),
        ) as SecurityRequirement,
      );
    } else {
      for (const name of [...optionalCredentialSchemes].sort(
        compareCodeUnits,
      )) {
        inferred.push(Object.freeze({ [name]: [] }) as SecurityRequirement);
      }
      // Optional credential headers do not make authentication mandatory.
      inferred.push(Object.freeze({}) as SecurityRequirement);
    }
    effectiveRequirements = Object.freeze(inferred);
    effectiveSecurityLocation = operationLocation;
  }
  const authentication = buildAuthenticationPolicy(
    effectiveRequirements,
    securitySchemes,
    settings.strict,
    diagnostics,
    effectiveSecurityLocation,
  );
  if (authentication === undefined) return undefined;
  const security = effectiveRequirements;

  const bodyStart = diagnostics.length;
  const body =
    rawOperation.requestBody === undefined
      ? undefined
      : compileRequestBody(
          rawOperation.requestBody,
          document,
          version,
          settings,
          diagnostics,
          pointer("paths", path, method, "requestBody"),
        );
  if (hasError(diagnostics, bodyStart)) return undefined;

  const responsesStart = diagnostics.length;
  const responses = compileResponses(
    rawOperation.responses,
    document,
    version,
    settings,
    diagnostics,
    pointer("paths", path, method, "responses"),
  );
  if (responses === undefined || hasError(diagnostics, responsesStart)) {
    return undefined;
  }

  if (body !== undefined) {
    if (propertyNames.has("body")) {
      diagnostics.push({
        severity: "error",
        code: "PARAMETER_DUPLICATE",
        message:
          "Request body maps to input 'body', which collides with a parameter named 'body'",
        location: operationLocation,
      });
      return undefined;
    }
    propertyNames.add("body");
    propertyEntries.push([
      "body",
      withDescription(body.schema, body.description),
    ]);
    if (body.required) required.push("body");
  }

  const sortedProperties = Object.fromEntries(
    propertyEntries.sort(([left], [right]) => compareCodeUnits(left, right)),
  );
  const inputSchema: JsonSchema = {
    type: "object",
    properties: sortedProperties,
    required: [...new Set(required)].sort(),
    additionalProperties: false,
  };
  const audit = auditInputSchema(inputSchema);
  if (!audit.supported) {
    for (const diagnostic of audit.diagnostics) {
      diagnostics.push({
        severity: "error",
        code: "SCHEMA_UNSUPPORTED",
        message: diagnostic.message,
        location: `${operationLocation}${diagnostic.path.replace(/^\$/, "")}`,
      });
    }
    return undefined;
  }

  const name = createToolName(
    rawOperation.operationId,
    method,
    path,
    nameState,
    diagnostics,
    operationLocation,
    settings.strict,
  );
  const description = createToolDescription(
    rawOperation.summary,
    rawOperation.description,
    method,
    path,
    diagnostics,
    operationLocation,
  );

  const operation: OperationPolicy = {};
  if (hasError(diagnostics, operationStart)) return undefined;

  const parameters = [...usableParameters]
    .map((parameter) => ({
      name: parameter.name,
      in: parameter.in,
      required: parameter.required,
      ...(parameter.style !== undefined ? { style: parameter.style } : {}),
      ...(parameter.explode !== undefined
        ? { explode: parameter.explode }
        : {}),
    }))
    .sort(
      (left, right) =>
        compareCodeUnits(left.name, right.name) ||
        compareCodeUnits(left.in, right.in),
    );

  const operationWarnings = [
    ...pathItemWarnings,
    ...diagnostics
      .slice(operationStart)
      .filter((d) => d.severity === "warning"),
  ];

  return {
    name,
    description,
    inputSchema,
    operation,
    method,
    path,
    ...(typeof rawOperation.operationId === "string"
      ? { operationId: rawOperation.operationId }
      : {}),
    readOnly: method === "get" || method === "head",
    deprecated,
    parameters,
    ...(body === undefined
      ? {}
      : {
          requestBody: {
            mediaType: body.mediaType,
            required: body.required,
            kind: body.kind,
            ...(body.encodings !== undefined
              ? { encodings: body.encodings }
              : {}),
          },
        }),
    responses,
    security,
    authentication,
    sourceLocation: operationLocation,
    // Only operation/path-item `servers` override the configured baseUrl.
    // Document-level `servers` are informational; deployment baseUrl wins.
    ...(((operationServers ?? pathItemServers) as
      readonly CompiledServer[] | undefined) !== undefined
      ? {
          servers: (operationServers ??
            pathItemServers) as readonly CompiledServer[],
        }
      : {}),
    ...(operationWarnings.length > 0 ? { warnings: operationWarnings } : {}),
  };
}

function collectParameters(
  value: unknown,
  document: Record<string, unknown>,
  version: OpenApiVersion,
  settings: NormalizedOptions,
  diagnostics: CompileDiagnostic[],
  location: string,
  methodAndLabel: string = "operation",
): ReadonlyMap<string, ParameterInfo> | undefined {
  const parameters = new Map<string, ParameterInfo>();
  if (value === undefined) return parameters;
  if (!Array.isArray(value)) {
    diagnostics.push({
      severity: "error",
      code: "PARAMETER_INVALID",
      message: "Parameters must be an array",
      location,
    });
    return undefined;
  }

  for (const [index, raw] of value.entries()) {
    const parameterLocation = `${location}/${index}`;
    const parameter = resolveObjectReference(
      raw,
      document,
      diagnostics,
      parameterLocation,
    );
    if (parameter === undefined) return undefined;

    if (
      typeof parameter.name !== "string" ||
      parameter.name.trim().length === 0
    ) {
      diagnostics.push({
        severity: "error",
        code: "PARAMETER_INVALID",
        message: "Parameter 'name' must be a non-empty string",
        location: parameterLocation,
      });
      return undefined;
    }
    if (
      typeof parameter.in !== "string" ||
      !PARAMETER_LOCATIONS.has(parameter.in)
    ) {
      diagnostics.push({
        severity: "error",
        code: "PARAMETER_INVALID",
        message: "Parameter 'in' must be path, query, header, or cookie",
        location: parameterLocation,
      });
      return undefined;
    }
    const parameterIn = parameter.in as "path" | "query" | "header" | "cookie";
    if (parameterIn === "cookie" && !COOKIE_NAME_TOKEN.test(parameter.name)) {
      diagnostics.push({
        severity: "error",
        code: "PARAMETER_INVALID",
        message: `Cookie parameter '${parameter.name}' has an invalid name; must be an RFC 6265 token without separators or control characters`,
        location: parameterLocation,
      });
      return undefined;
    }
    if (
      parameterIn === "header" &&
      TRANSPORT_HEADER_PARAMETERS.has(parameter.name.toLowerCase())
    ) {
      diagnostics.push({
        severity: "error",
        code: "PARAMETER_UNSUPPORTED",
        message: `Header parameter '${parameter.name}' is transport- or credential-controlled and cannot be a tool input`,
        location: parameterLocation,
      });
      return undefined;
    }
    // Content-based parameter: promote single JSON content schema when no
    // companion `schema` is present.
    if (
      Object.hasOwn(parameter, "content") &&
      !Object.hasOwn(parameter, "schema")
    ) {
      const content = parameter.content;
      if (isPlainObject(content) && Object.keys(content).length === 1) {
        const [mediaType] = Object.keys(content);
        const entry = (content as Record<string, unknown>)[mediaType ?? ""];
        const base =
          (mediaType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
        if (
          (base === "application/json" || base.endsWith("+json")) &&
          isPlainObject(entry) &&
          isPlainObject((entry as Record<string, unknown>).schema)
        ) {
          (parameter as Record<string, unknown>).schema = (
            entry as Record<string, unknown>
          ).schema;
          delete (parameter as Record<string, unknown>).content;
        } else {
          diagnostics.push({
            severity: "error",
            code: "PARAMETER_UNSUPPORTED",
            message: `Parameter '${parameter.name}' uses unsupported content media type '${mediaType ?? ""}'; only a single application/json entry is supported`,
            location: parameterLocation,
          });
          return undefined;
        }
      } else {
        diagnostics.push({
          severity: "error",
          code: "PARAMETER_UNSUPPORTED",
          message: "Content-encoded parameters are not supported",
          location: parameterLocation,
        });
        return undefined;
      }
    } else if (Object.hasOwn(parameter, "content")) {
      diagnostics.push({
        severity: "error",
        code: "PARAMETER_UNSUPPORTED",
        message: "Content-encoded parameters are not supported",
        location: parameterLocation,
      });
      return undefined;
    }
    if (!isPlainObject(parameter.schema)) {
      diagnostics.push({
        severity: "error",
        code: "PARAMETER_INVALID",
        message: "Parameter requires an object 'schema'",
        location: parameterLocation,
      });
      return undefined;
    }

    let required = false;
    if (Object.hasOwn(parameter, "required")) {
      if (typeof parameter.required !== "boolean") {
        diagnostics.push({
          severity: "error",
          code: "PARAMETER_INVALID",
          message: "Parameter 'required' must be a boolean",
          location: parameterLocation,
        });
        return undefined;
      }
      required = parameter.required;
    }
    if (parameterIn === "path" && !required) {
      diagnostics.push({
        severity: "error",
        code: "PARAMETER_INVALID",
        message: "Path parameters must declare required: true",
        location: parameterLocation,
      });
      return undefined;
    }

    if (
      Object.hasOwn(parameter, "description") &&
      typeof parameter.description !== "string"
    ) {
      diagnostics.push({
        severity: "error",
        code: "PARAMETER_INVALID",
        message: "Parameter 'description' must be a string",
        location: parameterLocation,
      });
      return undefined;
    }

    let parameterHasError = false;

    for (const key of Object.keys(parameter)) {
      if (PARAMETER_KEYS.has(key) || key.startsWith("x-")) continue;
      diagnostics.push({
        severity: settings.strict ? "error" : "warning",
        code: "PARAMETER_INVALID",
        message: `Unsupported parameter field '${key}'; remove this field or use an extension (x-${key})`,
        location: parameterLocation,
      });
      if (settings.strict) {
        parameterHasError = true;
      }
    }

    if (Object.hasOwn(parameter, "style")) {
      if (typeof parameter.style !== "string") {
        diagnostics.push({
          severity: "error",
          code: "PARAMETER_INVALID",
          message: `Parameter '${parameter.name}' 'style' must be a string`,
          location: `${parameterLocation}/style`,
        });
        parameterHasError = true;
      } else {
        const style = parameter.style;
        const allowedByIn: Record<string, readonly string[]> = {
          query: ["form", "spaceDelimited", "pipeDelimited", "deepObject"],
          cookie: ["form"],
          path: ["simple", "label", "matrix"],
          header: ["simple"],
        };
        const allowed = allowedByIn[parameterIn] ?? [];
        const styleForChecks = style;
        if (!allowed.includes(styleForChecks)) {
          diagnostics.push({
            severity: settings.strict ? "error" : "warning",
            code: "PARAMETER_UNSUPPORTED",
            message: `Parameter '${parameter.name}' in ${parameterIn} specifies unsupported style '${styleForChecks}'; supported styles for ${parameterIn} are ${allowed.join(", ")}`,
            location: `${parameterLocation}/style`,
          });
          if (settings.strict) parameterHasError = true;
        } else if (
          (parameterIn === "query" || parameterIn === "cookie") &&
          (styleForChecks === "spaceDelimited" ||
            styleForChecks === "pipeDelimited") &&
          Object.hasOwn(parameter, "explode") &&
          (parameter.explode as unknown) === true
        ) {
          diagnostics.push({
            severity: settings.strict ? "error" : "warning",
            code: "PARAMETER_UNSUPPORTED",
            message: `Parameter '${parameter.name}' specifies unsupported explode: true for style '${styleForChecks}'; only explode: false is supported`,
            location: `${parameterLocation}/explode`,
          });
          if (settings.strict) parameterHasError = true;
        } else if (
          parameterIn === "query" &&
          styleForChecks === "deepObject" &&
          Object.hasOwn(parameter, "explode") &&
          (parameter.explode as unknown) === false
        ) {
          diagnostics.push({
            severity: settings.strict ? "error" : "warning",
            code: "PARAMETER_UNSUPPORTED",
            message: `Query parameter '${parameter.name}' specifies unsupported explode: false for style 'deepObject'; only explode: true is supported`,
            location: `${parameterLocation}/explode`,
          });
          if (settings.strict) parameterHasError = true;
        }
      }
    }

    if (Object.hasOwn(parameter, "explode")) {
      if (typeof parameter.explode !== "boolean") {
        diagnostics.push({
          severity: "error",
          code: "PARAMETER_INVALID",
          message: `Parameter '${parameter.name}' 'explode' must be a boolean`,
          location: `${parameterLocation}/explode`,
        });
        parameterHasError = true;
      } else {
        const explode = parameter.explode;
        // Explode/style compatibility for spaceDelimited/pipeDelimited/deepObject
        // is enforced in the style block above; all other explode booleans are
        // accepted (executor honors them).
        void explode;
      }
    }

    if (Object.hasOwn(parameter, "allowReserved")) {
      if (typeof parameter.allowReserved !== "boolean") {
        diagnostics.push({
          severity: "error",
          code: "PARAMETER_INVALID",
          message: `Parameter '${parameter.name}' 'allowReserved' must be a boolean`,
          location: `${parameterLocation}/allowReserved`,
        });
        parameterHasError = true;
      } else if (parameterIn !== "query") {
        diagnostics.push({
          severity: settings.strict ? "error" : "warning",
          code: "PARAMETER_INVALID",
          message: `Parameter '${parameter.name}' in ${parameterIn} cannot specify 'allowReserved'; allowReserved is only valid for query parameters. Remove 'allowReserved'`,
          location: `${parameterLocation}/allowReserved`,
        });
        if (settings.strict) parameterHasError = true;
      } else if (parameter.allowReserved) {
        diagnostics.push({
          severity: settings.strict ? "error" : "warning",
          code: "PARAMETER_UNSUPPORTED",
          message: `Query parameter '${parameter.name}' specifies unsupported allowReserved: true; reserved characters are always percent-encoded. Remove 'allowReserved' or set to false`,
          location: `${parameterLocation}/allowReserved`,
        });
        if (settings.strict) parameterHasError = true;
      }
    }

    if (Object.hasOwn(parameter, "allowEmptyValue")) {
      if (typeof parameter.allowEmptyValue !== "boolean") {
        diagnostics.push({
          severity: "error",
          code: "PARAMETER_INVALID",
          message: `Parameter '${parameter.name}' 'allowEmptyValue' must be a boolean`,
          location: `${parameterLocation}/allowEmptyValue`,
        });
        parameterHasError = true;
      } else if (parameterIn !== "query") {
        diagnostics.push({
          severity: settings.strict ? "error" : "warning",
          code: "PARAMETER_INVALID",
          message: `Parameter '${parameter.name}' in ${parameterIn} cannot specify 'allowEmptyValue'; allowEmptyValue is only valid for query parameters. Remove 'allowEmptyValue'`,
          location: `${parameterLocation}/allowEmptyValue`,
        });
        if (settings.strict) parameterHasError = true;
      } else if (parameter.allowEmptyValue) {
        // allowEmptyValue: true is accepted; executor appends `name=` for empty values.
      }
    }

    if (Object.hasOwn(parameter, "deprecated")) {
      if (typeof parameter.deprecated !== "boolean") {
        diagnostics.push({
          severity: "error",
          code: "PARAMETER_INVALID",
          message: `Parameter '${parameter.name}' 'deprecated' must be a boolean`,
          location: `${parameterLocation}/deprecated`,
        });
        parameterHasError = true;
      }
    }

    if (parameterHasError && settings.strict) return undefined;

    const diagnosticsBefore = diagnostics.length;
    const schema = translateInputSchema(parameter.schema, {
      document,
      version,
      strict: settings.strict,
      maxRefDepth: settings.maxRefDepth,
      diagnostics,
      externalDocuments: settings.externalDocuments,
    });
    if (schema === undefined) {
      // Graceful degradation applies only to union-type parameters: skip a
      // parameter whose schema contains `anyOf`/`oneOf` and keep the tool
      // with its supported parameters, naming the parameter in the warning.
      // Every other undefined schema keeps the operation-dropping semantics.
      const skippedForUnion = settings.strict
        ? false
        : diagnostics
            .slice(diagnosticsBefore)
            .some(
              (d) =>
                d.code === "SCHEMA_COMPOSITION_UNSUPPORTED" &&
                d.severity === "warning",
            );
      if (!skippedForUnion) return undefined;
      diagnostics.push({
        severity: "warning",
        code: "SCHEMA_COMPOSITION_UNSUPPORTED",
        message: `Skipping parameter '${parameter.name}' in ${parameterIn} of ${methodAndLabel}: unsupported union composition`,
        location: parameterLocation,
      });
      continue;
    }

    const key = `${parameterIn}\u0000${parameter.name}`;
    if (parameters.has(key)) {
      diagnostics.push({
        severity: "error",
        code: "PARAMETER_DUPLICATE",
        message: `Parameter '${parameter.name}' in ${parameterIn} is declared more than once`,
        location: parameterLocation,
      });
      return undefined;
    }
    parameters.set(key, {
      name: parameter.name,
      in: parameterIn,
      schema,
      required,
      location: parameterLocation,
      ...(typeof parameter.style === "string"
        ? { style: parameter.style }
        : {}),
      ...(typeof parameter.explode === "boolean"
        ? { explode: parameter.explode }
        : {}),
      ...(typeof parameter.description === "string"
        ? { description: parameter.description }
        : {}),
    });
  }
  return parameters;
}

function compileRequestBody(
  value: unknown,
  document: Record<string, unknown>,
  version: OpenApiVersion,
  settings: NormalizedOptions,
  diagnostics: CompileDiagnostic[],
  location: string,
): InternalRequestBody | undefined {
  const requestBody = resolveObjectReference(
    value,
    document,
    diagnostics,
    location,
  );
  if (requestBody === undefined) return undefined;

  let required = false;
  if (Object.hasOwn(requestBody, "required")) {
    if (typeof requestBody.required !== "boolean") {
      diagnostics.push({
        severity: "error",
        code: "REQUEST_BODY_INVALID",
        message: "Request body 'required' must be a boolean",
        location,
      });
      return undefined;
    }
    required = requestBody.required;
  }

  if (
    Object.hasOwn(requestBody, "description") &&
    typeof requestBody.description !== "string"
  ) {
    diagnostics.push({
      severity: "error",
      code: "REQUEST_BODY_INVALID",
      message: "Request body 'description' must be a string",
      location,
    });
    return undefined;
  }

  if (!isPlainObject(requestBody.content)) {
    diagnostics.push({
      severity: "error",
      code: "REQUEST_BODY_INVALID",
      message: "Request body 'content' must be an object",
      location,
    });
    return undefined;
  }
  const selected = selectSupportedRequestBodyMediaType(
    Object.keys(requestBody.content),
  );
  if (selected === undefined) {
    diagnostics.push({
      severity: "error",
      code: "REQUEST_BODY_UNSUPPORTED",
      message:
        "Request body must declare a supported media type (application/json, application/x-www-form-urlencoded, or multipart/form-data)",
      location,
    });
    return undefined;
  }
  const { mediaType, kind } = selected;
  const media = requestBody.content[mediaType];
  if (!isPlainObject(media) || !isPlainObject(media.schema)) {
    diagnostics.push({
      severity: "error",
      code: "REQUEST_BODY_INVALID",
      message: `Request body media type '${mediaType}' requires an object schema`,
      location,
    });
    return undefined;
  }

  let encodings: Record<string, CompiledEncoding> | undefined;
  if (isPlainObject(media.encoding)) {
    encodings = {};
    for (const [propName, enc] of Object.entries(media.encoding)) {
      if (isPlainObject(enc)) {
        const entry: CompiledEncoding = {};
        if (typeof enc.contentType === "string")
          entry.contentType = enc.contentType;
        if (typeof enc.style === "string") entry.style = enc.style;
        if (typeof enc.explode === "boolean") entry.explode = enc.explode;
        encodings[propName] = entry;
      }
    }
  }

  const schema = translateInputSchema(media.schema, {
    document,
    version,
    strict: settings.strict,
    maxRefDepth: settings.maxRefDepth,
    diagnostics,
  });
  if (schema === undefined) return undefined;

  return {
    schema,
    mediaType,
    required,
    kind,
    ...(encodings && Object.keys(encodings).length > 0 ? { encodings } : {}),
    ...(typeof requestBody.description === "string"
      ? { description: requestBody.description }
      : {}),
  };
}

interface NormalizedMediaType {
  original: string;
  base: string;
}

function normalizeMediaTypes(
  mediaTypes: readonly string[],
): NormalizedMediaType[] {
  return mediaTypes
    .map((mediaType) => ({
      original: mediaType,
      base: mediaType.split(";")[0]?.trim().toLowerCase() ?? "",
    }))
    .sort((left, right) => compareCodeUnits(left.original, right.original));
}

function isJsonMediaType(base: string): boolean {
  return (
    base === "application/json" ||
    (base.startsWith("application/") && base.endsWith("+json"))
  );
}

function selectSupportedRequestBodyMediaType(
  mediaTypes: readonly string[],
): { mediaType: string; kind: RequestBodyKind } | undefined {
  const normalized = normalizeMediaTypes(mediaTypes);
  const json =
    normalized.find((entry) => entry.base === "application/json") ??
    normalized.find((entry) => isJsonMediaType(entry.base));
  if (json) return { mediaType: json.original, kind: "json" };

  const form = normalized.find(
    (entry) => entry.base === "application/x-www-form-urlencoded",
  );
  if (form) return { mediaType: form.original, kind: "form-urlencoded" };

  const multipart = normalized.find(
    (entry) => entry.base === "multipart/form-data",
  );
  if (multipart) return { mediaType: multipart.original, kind: "multipart" };

  return undefined;
}

function selectResponseMediaType(mediaTypes: readonly string[]): {
  mediaType: string;
  json: boolean;
} {
  const normalized = normalizeMediaTypes(mediaTypes);
  const json =
    normalized.find((entry) => entry.base === "application/json") ??
    normalized.find((entry) => isJsonMediaType(entry.base));
  if (json !== undefined) return { mediaType: json.original, json: true };
  // A response may legitimately declare only non-JSON content. Record the
  // media type so it is visible in metadata, but do not pretend to have a
  // schema for it.
  return { mediaType: normalized[0]?.original ?? "", json: false };
}

function isResponseStatusKey(status: string, version: OpenApiVersion): boolean {
  if (status === "default") return true;
  if (/^[1-5]\d\d$/.test(status)) return true;
  return version === "3.1" && /^[1-5]XX$/.test(status);
}

function compileResponses(
  value: unknown,
  document: Record<string, unknown>,
  version: OpenApiVersion,
  settings: NormalizedOptions,
  diagnostics: CompileDiagnostic[],
  location: string,
): readonly CompiledResponse[] | undefined {
  if (!isPlainObject(value) || Object.keys(value).length === 0) {
    diagnostics.push({
      severity: "error",
      code: "OPERATION_INVALID",
      message: "Operation 'responses' must be a non-empty object",
      location,
    });
    return undefined;
  }

  const responses: CompiledResponse[] = [];
  for (const status of Object.keys(value).sort(compareCodeUnits)) {
    const responseLocation = `${location}/${status}`;
    if (!isResponseStatusKey(status, version)) {
      diagnostics.push({
        severity: "error",
        code: "RESPONSE_INVALID",
        message:
          version === "3.1"
            ? `Response key '${status}' must be 'default', an exact status code, or a range such as '2XX'`
            : `Response key '${status}' must be 'default' or an exact status code; ranges require OpenAPI 3.1`,
        location: responseLocation,
      });
      return undefined;
    }

    const response = resolveObjectReference(
      value[status],
      document,
      diagnostics,
      responseLocation,
    );
    if (response === undefined) return undefined;

    for (const key of Object.keys(response)) {
      if (RESPONSE_KEYS.has(key) || key.startsWith("x-")) continue;
      diagnostics.push({
        severity: "error",
        code: "RESPONSE_INVALID",
        message: `Unsupported response field '${key}'`,
        location: responseLocation,
      });
      return undefined;
    }

    if (
      typeof response.description !== "string" ||
      response.description.trim().length === 0
    ) {
      diagnostics.push({
        severity: "error",
        code: "RESPONSE_INVALID",
        message: "Response 'description' must be a non-empty string",
        location: responseLocation,
      });
      return undefined;
    }

    let mediaType: string | undefined;
    let schema: JsonSchema | undefined;
    if (Object.hasOwn(response, "content")) {
      if (!isPlainObject(response.content)) {
        diagnostics.push({
          severity: "error",
          code: "RESPONSE_INVALID",
          message: "Response 'content' must be an object",
          location: responseLocation,
        });
        return undefined;
      }
      const mediaTypes = Object.keys(response.content);
      if (mediaTypes.length > 0) {
        const selected = selectResponseMediaType(mediaTypes);
        mediaType = selected.mediaType;
        if (selected.json) {
          const media = response.content[selected.mediaType];
          if (!isPlainObject(media)) {
            diagnostics.push({
              severity: "error",
              code: "RESPONSE_INVALID",
              message: `Response media type '${selected.mediaType}' must be an object`,
              location: responseLocation,
            });
            return undefined;
          }
          if (Object.hasOwn(media, "schema")) {
            if (!isPlainObject(media.schema)) {
              diagnostics.push({
                severity: "error",
                code: "RESPONSE_INVALID",
                message: `Response media type '${selected.mediaType}' requires an object schema`,
                location: responseLocation,
              });
              return undefined;
            }
            schema = translateOutputSchema(media.schema, {
              document,
              version,
              strict: settings.strict,
              maxRefDepth: settings.maxRefDepth,
              diagnostics,
            });
            if (schema === undefined) return undefined;
          }
        } else {
          diagnostics.push({
            severity: "warning",
            code: "RESPONSE_UNSUPPORTED",
            message: `Response '${status}' declares only non-JSON content; the media type is recorded without a schema`,
            location: responseLocation,
          });
        }
      }
    }

    responses.push({
      status,
      description: response.description,
      ...(mediaType === undefined ? {} : { mediaType }),
      ...(schema === undefined ? {} : { schema }),
    });
  }
  return responses;
}

interface ResolvedSecurity {
  requirements: readonly SecurityRequirement[];
  location: string;
}

function resolveOperationSecurity(
  operation: Record<string, unknown>,
  schemes: Readonly<Record<string, CompiledSecurityScheme>>,
  globalSecurity: readonly SecurityRequirement[],
  globalLocation: string,
  diagnostics: CompileDiagnostic[],
  location: string,
): ResolvedSecurity | undefined {
  if (!Object.hasOwn(operation, "security")) {
    return { requirements: globalSecurity, location: globalLocation };
  }
  const requirements = parseSecurityRequirements(
    operation.security,
    schemes,
    diagnostics,
    `${location}/security`,
  );
  if (requirements === undefined) return undefined;
  return { requirements, location: `${location}/security` };
}

function parseServersField(
  value: unknown,
  diagnostics: CompileDiagnostic[],
  location: string,
): readonly CompiledServer[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    diagnostics.push({
      severity: "error",
      code: "DOCUMENT_INVALID",
      message: "Servers must be a non-empty array",
      location,
    });
    return null;
  }
  const result: CompiledServer[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isPlainObject(entry) || typeof entry.url !== "string") {
      diagnostics.push({
        severity: "error",
        code: "DOCUMENT_INVALID",
        message: `Servers entry ${index} must be an object with a string 'url'`,
        location: `${location}/${index}`,
      });
      return null;
    }
    let variables:
      Record<string, { default: string; enum?: readonly string[] }> | undefined;
    if (Object.hasOwn(entry, "variables")) {
      if (!isPlainObject(entry.variables)) {
        diagnostics.push({
          severity: "error",
          code: "DOCUMENT_INVALID",
          message: `Servers entry ${index} 'variables' must be an object`,
          location: `${location}/${index}/variables`,
        });
        return null;
      }
      variables = {};
      for (const [name, v] of Object.entries(
        entry.variables as Record<string, unknown>,
      )) {
        if (!isPlainObject(v) || typeof v.default !== "string") {
          diagnostics.push({
            severity: "error",
            code: "DOCUMENT_INVALID",
            message: `Server variable '${name}' must declare a string 'default'`,
            location: `${location}/${index}/variables/${name}`,
          });
          return null;
        }
        const varEntry: { default: string; enum?: readonly string[] } = {
          default: v.default,
        };
        if (Object.hasOwn(v, "enum")) {
          if (
            !Array.isArray(v.enum) ||
            !v.enum.every((e) => typeof e === "string")
          ) {
            diagnostics.push({
              severity: "error",
              code: "DOCUMENT_INVALID",
              message: `Server variable '${name}' 'enum' must be an array of strings`,
              location: `${location}/${index}/variables/${name}/enum`,
            });
            return null;
          }
          varEntry.enum = v.enum;
        }
        variables[name] = varEntry;
      }
    }
    const url = entry.url;
    // Relative server URLs are allowed (resolved against baseUrl at runtime);
    // absolute URLs must be http(s) without credentials.
    if (!url.startsWith("/")) {
      // absolute form: try URL parse after variable substitution with defaults.
      const substituted = substituteServerVariables(url, variables);
      try {
        const parsed = new URL(substituted);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          throw new Error("protocol");
        }
        if (parsed.username || parsed.password) throw new Error("credentials");
      } catch {
        diagnostics.push({
          severity: "error",
          code: "DOCUMENT_INVALID",
          message: `Server URL '${url}' must be an absolute http(s) URL without credentials (after variable substitution) or a path-relative URL starting with '/'`,
          location: `${location}/${index}/url`,
        });
        return null;
      }
    } else if (url.includes("://")) {
      diagnostics.push({
        severity: "error",
        code: "DOCUMENT_INVALID",
        message: `Server URL '${url}' must be an absolute http(s) URL or a path-relative URL starting with '/'`,
        location: `${location}/${index}/url`,
      });
      return null;
    }
    result.push(variables ? { url, variables } : { url });
  }
  return result;
}

function substituteServerVariables(
  template: string,
  variables: Record<string, { default: string }> | undefined,
): string {
  if (!variables) return template;
  return template.replace(
    /\{([^{}]+)\}/g,
    (_m, name: string) => variables[name]?.default ?? `{${name}}`,
  );
}

function readOpenApiVersion(
  document: Record<string, unknown>,
  diagnostics: CompileDiagnostic[],
): OpenApiVersion | undefined {
  const raw = document.openapi;
  if (typeof raw !== "string") {
    diagnostics.push({
      severity: "error",
      code: "OPENAPI_VERSION_UNSUPPORTED",
      message: "OpenAPI document requires a string 'openapi' version",
      location: "#/openapi",
    });
    return undefined;
  }
  const match = /^3\.(0|1)(?:\.\d+)?(?:[-+].*)?$/.exec(raw);
  if (match === null) {
    diagnostics.push({
      severity: "error",
      code: "OPENAPI_VERSION_UNSUPPORTED",
      message: `OpenAPI version '${raw}' is not supported; expected 3.0.x or 3.1.x`,
      location: "#/openapi",
    });
    return undefined;
  }
  return `3.${match[1]}` as OpenApiVersion;
}

function validateInfo(
  document: Record<string, unknown>,
  diagnostics: CompileDiagnostic[],
): void {
  if (!isPlainObject(document.info)) {
    diagnostics.push({
      severity: "error",
      code: "DOCUMENT_INVALID",
      message: "OpenAPI 'info' must be an object",
      location: "#/info",
    });
    return;
  }
  for (const field of ["title", "version"]) {
    const value = document.info[field];
    if (typeof value !== "string" || value.trim().length === 0) {
      diagnostics.push({
        severity: "error",
        code: "DOCUMENT_INVALID",
        message: `OpenAPI 'info.${field}' must be a non-empty string`,
        location: `#/info/${field}`,
      });
    }
  }
}

function withDescription(
  schema: JsonSchema,
  description: string | undefined,
): JsonSchema {
  if (
    description === undefined ||
    description.length === 0 ||
    typeof schema.description === "string"
  ) {
    return schema;
  }
  return { ...schema, description };
}

function hasError(
  diagnostics: readonly CompileDiagnostic[],
  start: number,
): boolean {
  return diagnostics
    .slice(start)
    .some((diagnostic) => diagnostic.severity === "error");
}

/** Locale-independent ordering so output is identical on every host. */
function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

interface BuildResultArguments {
  tools: readonly CompiledOperation[];
  diagnostics: readonly CompileDiagnostic[];
  securitySchemes: Readonly<Record<string, CompiledSecurityScheme>>;
  sourceHash: string;
  contractRevision: string;
  openapiVersion: OpenApiVersion | "unknown";
}

function buildResult(arguments_: BuildResultArguments): CompileResult {
  const toolEntries: ManifestToolEntry[] = arguments_.tools.map((tool) => ({
    name: tool.name,
    hash: hashTool(tool),
  }));
  const toolsetHash = hashWithPrefix(
    stableStringify({
      manifestVersion: 1,
      compilerVersion: COMPILER_VERSION,
      contractRevision: arguments_.contractRevision,
      tools: toolEntries,
    }),
  );
  const warnings = arguments_.diagnostics.filter(
    (diagnostic) => diagnostic.severity === "warning",
  );
  const manifest: CompileManifest = {
    manifestVersion: 1,
    compilerVersion: COMPILER_VERSION,
    openapiVersion: arguments_.openapiVersion,
    sourceHash: arguments_.sourceHash,
    contractRevision: arguments_.contractRevision,
    toolsetHash,
    toolCount: toolEntries.length,
    tools: toolEntries,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
  return {
    ok: !arguments_.diagnostics.some(
      (diagnostic) => diagnostic.severity === "error",
    ),
    tools: arguments_.tools,
    diagnostics: arguments_.diagnostics,
    securitySchemes: arguments_.securitySchemes,
    sourceHash: arguments_.sourceHash,
    contractRevision: arguments_.contractRevision,
    manifest,
  };
}

function hashTool(tool: CompiledOperation): string {
  return hashWithPrefix(
    stableStringify({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      operation: tool.operation,
      method: tool.method,
      path: tool.path,
      operationId: tool.operationId ?? null,
      readOnly: tool.readOnly,
      deprecated: tool.deprecated,
      parameters: tool.parameters,
      requestBody: tool.requestBody ?? null,
      responses: tool.responses,
      security: tool.security,
      authentication: tool.authentication,
      servers: tool.servers ?? null,
      ...(tool.warnings !== undefined && tool.warnings.length > 0
        ? { warnings: tool.warnings }
        : {}),
    }),
  );
}

function normalizeOptions(options: CompileOptions): NormalizedOptions {
  if (
    typeof options !== "object" ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new TypeError("Compile options must be an object");
  }
  if (options.strict !== undefined && typeof options.strict !== "boolean") {
    throw new TypeError("Compile option 'strict' must be a boolean");
  }
  if (
    options.includeDeprecated !== undefined &&
    typeof options.includeDeprecated !== "boolean"
  ) {
    throw new TypeError("Compile option 'includeDeprecated' must be a boolean");
  }
  if (
    options.authHeaderPolicy !== undefined &&
    options.authHeaderPolicy !== "map" &&
    options.authHeaderPolicy !== "strip" &&
    options.authHeaderPolicy !== "reject"
  ) {
    throw new TypeError(
      "Compile option 'authHeaderPolicy' must be 'map', 'strip', or 'reject'",
    );
  }
  return {
    strict: options.strict ?? true,
    includeDeprecated: options.includeDeprecated ?? false,
    authHeaderPolicy: options.authHeaderPolicy ?? "map",
    maxSourceBytes: boundedInteger(
      "maxSourceBytes",
      options.maxSourceBytes,
      DEFAULT_MAX_SOURCE_BYTES,
      MAX_SOURCE_BYTES_LIMIT,
    ),
    maxRefDepth: boundedInteger(
      "maxRefDepth",
      options.maxRefDepth,
      DEFAULT_MAX_REF_DEPTH,
      MAX_REF_DEPTH_LIMIT,
    ),
    maxOperations: boundedInteger(
      "maxOperations",
      options.maxOperations,
      DEFAULT_MAX_OPERATIONS,
      MAX_OPERATIONS_LIMIT,
    ),
    externalDocuments:
      options.externalDocuments &&
      typeof options.externalDocuments === "object" &&
      !Array.isArray(options.externalDocuments)
        ? (options.externalDocuments as Record<string, Record<string, unknown>>)
        : {},
  };
}

function boundedInteger(
  name: string,
  value: unknown,
  fallback: number,
  maximum: number,
): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new TypeError(`Compile option '${name}' must be a positive integer`);
  }
  if ((value as number) > maximum) {
    throw new TypeError(`Compile option '${name}' must not exceed ${maximum}`);
  }
  return value as number;
}

// Keep the exported description limit visible to consumers that bound their
// own generated manifests.
export { MAX_TOOL_DESCRIPTION_LENGTH };
