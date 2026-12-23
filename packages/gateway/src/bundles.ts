import { createHash } from "node:crypto";
import type { FieldSelection, ToolDefinition } from "@chainmcp/core";
import { normalizeAllowedHost } from "@chainmcp/executor";
import type { ContractRegistry } from "./registry.js";
import {
  type BundleDefinition,
  type BundleResolvedTool,
  type BundleToolReference,
  type ContractDestinationPolicy,
  type ContractLimits,
  type ContractRevision,
  GatewayError,
  type PublishBundleOptions,
} from "./types.js";

/** Prefix of the derived contract name for a bundle. */
export const BUNDLE_CONTRACT_PREFIX = "bundle:";

/** Default upper bound on the number of tools a bundle may select. */
export const DEFAULT_BUNDLE_MAX_TOOLS = 40;

const BUNDLE_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const TOOL_NAME_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_BUNDLE_LIMIT = 10_000;
const SAFE_METHODS = new Set(["get", "head", "options"]);
const MUTATING_METHODS = new Set(["post", "put", "patch", "delete"]);

/** Derived contract name for a bundle id. */
export function bundleContractName(bundleId: string): string {
  return `${BUNDLE_CONTRACT_PREFIX}${bundleId}`;
}

/** True when a contract name is a derived bundle contract. */
export function isBundleContractName(contractName: string): boolean {
  return contractName.startsWith(BUNDLE_CONTRACT_PREFIX);
}

/** Reads the bundle definition recorded in a derived revision's metadata. */
export function readBundleDefinition(
  revision: Pick<ContractRevision, "metadata">,
): BundleDefinition | undefined {
  const raw = revision.metadata?.bundle;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  return raw as BundleDefinition;
}

/**
 * Reconstructs the editable publish references from a persisted bundle
 * definition. `BundleResolvedTool.name` is the visible name, so the original
 * name override is recovered by stripping the prefix when it is present.
 */
export function bundleDefinitionToolReferences(
  definition: BundleDefinition,
): BundleToolReference[] {
  return definition.tools.map((entry) => {
    const prefix = entry.prefix;
    let base = entry.name;
    if (prefix !== undefined && base.startsWith(`${prefix}__`)) {
      base = base.slice(prefix.length + 2);
    }
    const nameOverride = base !== entry.tool ? base : undefined;
    return {
      contract: entry.contract,
      tool: entry.tool,
      revisionId: entry.revisionId,
      ...(nameOverride !== undefined ? { name: nameOverride } : {}),
      ...(prefix !== undefined ? { prefix } : {}),
      ...(entry.description !== undefined
        ? { description: entry.description }
        : {}),
      ...(entry.projection !== undefined
        ? { projection: entry.projection }
        : {}),
      ...(entry.cache !== undefined ? { cache: entry.cache } : {}),
    };
  });
}

export interface ResolvedBundleSelection {
  readonly contractName: string;
  readonly tools: readonly ToolDefinition[];
  readonly destinationPolicy: ContractDestinationPolicy;
  readonly requiredScopes: readonly string[];
  readonly limits: ContractLimits | undefined;
  readonly definition: BundleDefinition;
  readonly sourceHash: string;
}

/**
 * Resolves a bundle selection against the registry.
 *
 * Fails closed with the ADR 0038 codes: `BUNDLE_EMPTY`, `BUNDLE_TOO_LARGE`,
 * `BUNDLE_SOURCE_MISSING`, `TOOL_NAME_COLLISION`, and `DESTINATION_INVALID`
 * when source allowlists do not intersect.
 */
export function resolveBundleSelection(
  registry: ContractRegistry,
  options: PublishBundleOptions,
): ResolvedBundleSelection {
  const { tenantId, id } = options;
  if (typeof tenantId !== "string" || tenantId.trim().length === 0) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      "tenantId must be a non-empty string",
    );
  }
  if (typeof id !== "string" || !BUNDLE_ID_REGEX.test(id)) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      `Bundle id '${String(id)}' is invalid. Must be 1-64 alphanumeric characters, hyphens, or underscores`,
    );
  }
  if (!Array.isArray(options.tools)) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      "Bundle tools must be an array of tool references",
    );
  }
  const maxTools = options.maxTools ?? DEFAULT_BUNDLE_MAX_TOOLS;
  if (
    !Number.isInteger(maxTools) ||
    maxTools < 1 ||
    maxTools > MAX_BUNDLE_LIMIT
  ) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      `Bundle maxTools must be an integer between 1 and ${MAX_BUNDLE_LIMIT}`,
    );
  }
  if (options.tools.length === 0) {
    throw new GatewayError(
      "BUNDLE_EMPTY",
      "A bundle must select at least one tool",
    );
  }
  if (options.tools.length > maxTools) {
    throw new GatewayError(
      "BUNDLE_TOO_LARGE",
      `Bundle '${id}' selects ${options.tools.length} tools, above maxTools ${maxTools}`,
    );
  }

  const contractName = bundleContractName(id);
  const seenNames = new Set<string>();
  const resolvedTools: ToolDefinition[] = [];
  const definitionTools: BundleResolvedTool[] = [];
  const sourceRevisions: ContractRevision[] = [];
  const scopes = new Set<string>();

  for (const reference of options.tools) {
    const resolved = resolveToolReference(registry, tenantId, reference);
    const visibleName = visibleToolName(reference, resolved.tool.name);
    if (seenNames.has(visibleName)) {
      throw new GatewayError(
        "TOOL_NAME_COLLISION",
        `Bundle '${id}' selects tool name '${visibleName}' more than once`,
      );
    }
    seenNames.add(visibleName);

    const tool = buildBundleTool(
      reference,
      resolved.tool,
      visibleName,
      resolved.revision,
    );
    for (const scope of tool.operation.requiredScopes ?? []) {
      scopes.add(scope);
    }
    resolvedTools.push(tool);
    sourceRevisions.push(resolved.revision);
    definitionTools.push({
      contract: reference.contract,
      tool: resolved.tool.name,
      revisionId: resolved.revision.revisionId,
      name: visibleName,
      ...(reference.prefix !== undefined ? { prefix: reference.prefix } : {}),
      ...(reference.description !== undefined
        ? { description: reference.description }
        : {}),
      ...(reference.projection !== undefined
        ? { projection: reference.projection }
        : {}),
      ...(reference.cache !== undefined ? { cache: reference.cache } : {}),
    });
  }

  // A bundle is served as another active contract of the same tenant, so its
  // visible names must not collide with any currently active contract,
  // including the source contracts the tools were selected from.
  for (const active of registry.listActiveRevisions(tenantId)) {
    if (active.contractName === contractName) continue;
    for (const tool of active.tools) {
      if (seenNames.has(tool.name)) {
        throw new GatewayError(
          "TOOL_NAME_COLLISION",
          `Bundle '${id}' tool name '${tool.name}' collides with active tool from contract '${active.contractName}'`,
        );
      }
    }
  }

  const destinationPolicy = intersectDestinationPolicy(sourceRevisions);
  const requiredScopes = [...scopes].sort();
  const limits = intersectLimits(sourceRevisions);
  const definition: BundleDefinition = {
    bundleId: id,
    tenantId,
    maxTools,
    tools: definitionTools,
  };

  const sourceHash = createHash("sha256")
    .update(
      JSON.stringify({
        domain: "chainmcp.bundle.v1",
        tenantId,
        bundleId: id,
        tools: definitionTools.map((tool) => ({
          contract: tool.contract,
          tool: tool.tool,
          revisionId: tool.revisionId,
          name: tool.name,
          prefix: tool.prefix ?? null,
          description: tool.description ?? null,
          projection: tool.projection ?? null,
          cache: tool.cache ?? null,
        })),
        destination: {
          baseUrl: destinationPolicy.baseUrl,
          allowedHosts: [...destinationPolicy.allowedHosts].sort(),
          allowInsecureHttp: destinationPolicy.allowInsecureHttp === true,
        },
        requiredScopes,
        limits: limits ?? null,
      }),
    )
    .digest("hex");

  return {
    contractName,
    tools: resolvedTools,
    destinationPolicy,
    requiredScopes,
    limits,
    definition,
    sourceHash,
  };
}

function resolveToolReference(
  registry: ContractRegistry,
  tenantId: string,
  reference: BundleToolReference,
): { readonly revision: ContractRevision; readonly tool: ToolDefinition } {
  if (typeof reference !== "object" || reference === null) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      "Bundle tool references must be objects",
    );
  }
  if (
    typeof reference.contract !== "string" ||
    reference.contract.trim().length === 0
  ) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      "Bundle tool reference requires a non-empty 'contract'",
    );
  }
  if (
    typeof reference.tool !== "string" ||
    reference.tool.trim().length === 0
  ) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      "Bundle tool reference requires a non-empty 'tool'",
    );
  }
  if (isBundleContractName(reference.contract)) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      `Bundle tool reference cannot target bundle contract '${reference.contract}': bundles cannot nest`,
    );
  }

  let revision: ContractRevision | undefined;
  if (reference.revisionId !== undefined) {
    if (
      typeof reference.revisionId !== "string" ||
      reference.revisionId.trim().length === 0
    ) {
      throw new GatewayError(
        "POLICY_VIOLATION",
        "Bundle tool reference 'revisionId' must be a non-empty string",
      );
    }
    revision = registry.getRevision(reference.revisionId);
    if (
      !revision ||
      revision.tenantId !== tenantId ||
      revision.contractName !== reference.contract
    ) {
      revision = undefined;
    }
  } else {
    revision = registry.getActiveRevision(tenantId, reference.contract);
  }
  if (!revision) {
    throw new GatewayError(
      "BUNDLE_SOURCE_MISSING",
      `Bundle source revision for contract '${reference.contract}'${
        reference.revisionId === undefined
          ? " (active)"
          : ` at '${reference.revisionId}'`
      } was not found for tenant '${tenantId}'`,
    );
  }
  const tool = revision.tools.find(
    (candidate) => candidate.name === reference.tool,
  );
  if (!tool) {
    throw new GatewayError(
      "BUNDLE_SOURCE_MISSING",
      `Tool '${reference.tool}' was not found in contract '${reference.contract}' revision '${revision.revisionId}'`,
    );
  }
  return { revision, tool };
}

function visibleToolName(
  reference: BundleToolReference,
  sourceName: string,
): string {
  if (reference.name !== undefined) {
    if (
      typeof reference.name !== "string" ||
      reference.name.trim().length === 0
    ) {
      throw new GatewayError(
        "POLICY_VIOLATION",
        "Bundle tool reference 'name' must be a non-empty string",
      );
    }
  }
  if (reference.prefix !== undefined) {
    if (
      typeof reference.prefix !== "string" ||
      !/^[a-zA-Z0-9_-]{1,32}$/.test(reference.prefix)
    ) {
      throw new GatewayError(
        "POLICY_VIOLATION",
        `Bundle tool prefix '${String(reference.prefix)}' is invalid. Must be 1-32 alphanumeric characters, hyphens, or underscores`,
      );
    }
  }
  const base = reference.name ?? sourceName;
  const name =
    reference.prefix !== undefined ? `${reference.prefix}__${base}` : base;
  if (!TOOL_NAME_REGEX.test(name)) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      `Bundle tool name '${name}' is invalid. Must be 1-64 alphanumeric characters, hyphens, or underscores`,
    );
  }
  return name;
}

function buildBundleTool(
  reference: BundleToolReference,
  sourceTool: ToolDefinition,
  name: string,
  sourceRevision: ContractRevision,
): ToolDefinition {
  if (
    reference.description !== undefined &&
    typeof reference.description !== "string"
  ) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      "Bundle tool reference 'description' must be a string",
    );
  }
  if (reference.projection !== undefined) {
    assertFieldSelection(reference.projection);
  }
  const cache =
    reference.cache !== undefined
      ? validatedCacheOverride(reference, sourceTool, sourceRevision)
      : sourceTool.cache;
  const output =
    reference.projection !== undefined
      ? { ...(sourceTool.output ?? {}), fields: reference.projection }
      : sourceTool.output;

  return {
    ...sourceTool,
    name,
    description: reference.description ?? sourceTool.description,
    operation: { ...sourceTool.operation },
    ...(output !== undefined ? { output } : {}),
    ...(cache !== undefined ? { cache } : {}),
    execute: (input: unknown, context) => sourceTool.execute(input, context),
  };
}

function validatedCacheOverride(
  reference: BundleToolReference,
  sourceTool: ToolDefinition,
  sourceRevision: ContractRevision,
): ToolDefinition["cache"] {
  const cache = reference.cache;
  if (
    typeof cache !== "object" ||
    cache === null ||
    typeof cache.ttlSeconds !== "number" ||
    !Number.isFinite(cache.ttlSeconds) ||
    cache.ttlSeconds <= 0
  ) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      "Bundle tool cache policy requires a positive ttlSeconds",
    );
  }
  const method = operationMethod(sourceRevision, sourceTool.name);
  if (method === undefined || !SAFE_METHODS.has(method)) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      `Bundle tool '${reference.contract}/${sourceTool.name}' cannot set cache: ${
        method !== undefined && MUTATING_METHODS.has(method)
          ? `HTTP method ${method.toUpperCase()} is a mutation and mutations must never be cached`
          : "its HTTP method is unknown, so it cannot be proven read-only"
      }`,
    );
  }
  return cache;
}

function operationMethod(
  revision: ContractRevision,
  toolName: string,
): string | undefined {
  const metadata = revision.metadata;
  const methods = metadata?.operationMethods;
  if (typeof methods === "object" && methods !== null) {
    const method = (methods as Record<string, unknown>)[toolName];
    if (typeof method === "string") return method.toLowerCase();
  }
  const descriptors = metadata?.descriptorSet;
  if (Array.isArray(descriptors)) {
    for (const descriptor of descriptors) {
      if (
        typeof descriptor === "object" &&
        descriptor !== null &&
        (descriptor as { name?: unknown }).name === toolName &&
        typeof (descriptor as { method?: unknown }).method === "string"
      ) {
        return (descriptor as { method: string }).method.toLowerCase();
      }
    }
  }
  return undefined;
}

function assertFieldSelection(selection: FieldSelection): void {
  if (
    typeof selection !== "object" ||
    selection === null ||
    Array.isArray(selection)
  ) {
    throw new GatewayError(
      "POLICY_VIOLATION",
      "Bundle tool projection must be an object with include/exclude path arrays",
    );
  }
  for (const key of ["include", "exclude"] as const) {
    const value = selection[key];
    if (
      value !== undefined &&
      (!Array.isArray(value) ||
        value.some((entry) => typeof entry !== "string" || entry.length === 0))
    ) {
      throw new GatewayError(
        "POLICY_VIOLATION",
        `Bundle tool projection '${key}' must be an array of non-empty strings`,
      );
    }
  }
}

function intersectDestinationPolicy(
  revisions: readonly ContractRevision[],
): ContractDestinationPolicy {
  const normalized = revisions.map((revision) => ({
    revision,
    hosts: revision.destinationPolicy.allowedHosts.map((host) =>
      normalizeAllowedHost(host),
    ),
  }));
  const first = normalized[0];
  if (!first) {
    throw new GatewayError(
      "BUNDLE_EMPTY",
      "A bundle must select at least one tool",
    );
  }
  const others = normalized.slice(1).map((entry) => new Set(entry.hosts));
  const allowedHosts = first.hosts.filter((host) =>
    others.every((other) => other.has(host)),
  );
  if (allowedHosts.length === 0) {
    throw new GatewayError(
      "DESTINATION_INVALID",
      `Bundle source destination allowlists do not intersect: ${normalized
        .map(
          (entry) =>
            `${entry.revision.contractName} [${entry.hosts.join(", ")}]`,
        )
        .join(", ")}`,
    );
  }

  const allowedSet = new Set(allowedHosts);
  let baseUrl: string | undefined;
  for (const { revision } of normalized) {
    const parsed = new URL(revision.destinationPolicy.baseUrl);
    if (parsed.protocol !== "https:") continue;
    if (allowedSet.has(parsed.hostname.toLowerCase())) {
      baseUrl = revision.destinationPolicy.baseUrl;
      break;
    }
  }
  if (baseUrl === undefined) {
    baseUrl = `https://${allowedHosts[0]}`;
  }
  const allowInsecureHttp = normalized.every(
    ({ revision }) => revision.destinationPolicy.allowInsecureHttp === true,
  );
  return {
    baseUrl,
    allowedHosts,
    ...(allowInsecureHttp ? { allowInsecureHttp: true } : {}),
  };
}

function intersectLimits(
  revisions: readonly ContractRevision[],
): ContractLimits | undefined {
  const defined = revisions
    .map((revision) => revision.limits)
    .filter((limits): limits is ContractLimits => limits !== undefined);
  if (defined.length === 0) return undefined;
  const tightest = (key: keyof ContractLimits): number | undefined => {
    const values = defined
      .map((limits) => limits[key])
      .filter((value): value is number => value !== undefined);
    return values.length === 0 ? undefined : Math.min(...values);
  };
  const timeoutMs = tightest("timeoutMs");
  const maxResponseBytes = tightest("maxResponseBytes");
  const maxRequestBytes = tightest("maxRequestBytes");
  const maxRedirects = tightest("maxRedirects");
  return {
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}),
    ...(maxRequestBytes !== undefined ? { maxRequestBytes } : {}),
    ...(maxRedirects !== undefined ? { maxRedirects } : {}),
  };
}
