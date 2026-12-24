import { randomBytes } from "node:crypto";
import {
  analyzeTelemetryDiagnostics,
  redactValue,
  type DiagnosticAnalyzerOptions,
  type DiagnosticReport,
  type ToolDiagnosticDescriptor,
} from "@chainmcp/analytics";
import { compileOpenApi } from "@chainmcp/compiler";
import {
  assertFieldSelection,
  createFieldProjector,
  type FieldSelection,
  type Tokenizer,
  type ToolContext,
  type ToolDefinition,
  type ToolRuntime,
} from "@chainmcp/core";
import type { StorageDriver, TelemetryEvent } from "@chainmcp/storage";
import {
  DeclarativeDescriptorError,
  DeclarativeToolSource,
  MAX_DECLARATIVE_DESCRIPTORS,
  type DeclarativeDescriptorIssue,
  type DeclarativeToolDescriptor,
  type ParsedDeclarativeTool,
} from "@chainmcp/declarative";
import {
  DEFAULT_SPEC_MAX_BYTES,
  DEFAULT_SPEC_TIMEOUT_MS,
  createUpstreamExecutor,
  loadSpec,
  normalizeAllowedHost,
  normalizeHostname,
} from "@chainmcp/executor";
import {
  BUNDLE_CONTRACT_PREFIX,
  bundleContractName,
  bundleDefinitionToolReferences,
  DEFAULT_BUNDLE_MAX_TOOLS,
  isBundleContractName,
  readBundleDefinition,
  resolveBundleSelection,
  type BundleDefinition,
  type BundleToolReference,
  type ContractDestinationPolicy,
  type ContractLimits,
  type ContractRevision,
  type ContractRevisionStatus,
  type DynamicGateway,
  type ResolvedBundleSelection,
  GatewayError,
} from "@chainmcp/gateway";

import {
  assertTenantAllowed,
  authenticateAdminToken,
  validateAdminTokens,
  type DeclarativeAdminPrincipal,
} from "./auth.js";
import { evaluateDescriptorSet } from "./evaluate.js";
import {
  InMemoryDescriptorRevisionStore,
  createDescriptorRevisionId,
  descriptorToolsetHash,
  toStoredRevisionSummary,
} from "./store.js";
import {
  DeclarativeAdminError,
  DescriptorStoreError,
  MAX_DECLARATIVE_ADMIN_REQUEST_BYTES,
  type DeclarativeAdminAuditEvent,
  type DeclarativeAdminAuditEventType,
  type DeclarativeAdminBundleCompareResponse,
  type DeclarativeAdminBundleConnection,
  type DeclarativeAdminBundleDefinition,
  type DeclarativeAdminBundleExportInput,
  type DeclarativeAdminBundleExporter,
  type DeclarativeAdminBundleExportResult,
  type DeclarativeAdminBundleExportSource,
  type DeclarativeAdminBundleDefinitionTool,
  type DeclarativeAdminBundleDetail,
  type DeclarativeAdminBundleInsightsResponse,
  type DeclarativeAdminBundleMetricsResponse,
  type DeclarativeAdminBundlePreview,
  type DeclarativeAdminBundleProposalSummary,
  type DeclarativeAdminBundleRevisionSummary,
  type DeclarativeAdminBundleStatus,
  type DeclarativeAdminBundleSuggestion,
  type DeclarativeAdminBundleSummary,
  type DeclarativeAdminBundleToolComparison,
  type DeclarativeAdminMcpTestResult,
  type DeclarativeAdminContractBinding,
  type DeclarativeAdminOptions,
  type DeclarativeAdminPublishedRevision,
  type DeclarativeAdminRestoreResult,
  type DeclarativeAdminSourceDetail,
  type DeclarativeAdminSourceRevisionSummary,
  type DeclarativeAdminSourceSummary,
  type DeclarativeAdminSpecIntakeResult,
  type DeclarativeAdminSpecSourceKind,
  type DeclarativeAdminSpecToolSummary,
  type DeclarativeAdminStoredRevisionSummary,
  type DeclarativeAdminToolSummary,
  type DescriptorRevisionStore,
  type ProposalDiffReport,
  type StoredDescriptorRevision,
  type TelemetryEventResponse,
  type TelemetryMetricsResponse,
  type TelemetryMetricsSummary,
  type TelemetryToolMetrics,
} from "./types.js";
import {
  KvSpecSourceStore,
  type SpecSourceStore,
  type StoredSpecSourceMeta,
  type StoredSpecSourceRevision,
} from "./source-store.js";
import {
  computeBundleProposalDiffAndSavings,
  computeProposalDiffAndSavings,
  type BundleDiffTool,
} from "./proposals.js";
import {
  generateClientExportSnippets,
  type ClientSnippetsResponse,
} from "./snippets.js";
import { ADMIN_APP_CSS, ADMIN_APP_JS, ADMIN_INDEX_HTML } from "./ui.js";
import { createMetaMcpTools, type MetaMcpToolsOptions } from "./agent-tools.js";

const CONTRACT_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_BODY_LIMIT = 10 * 1_048_576;
const MIN_BODY_LIMIT = 1_024;

function bundleMcpPath(tenantId: string, bundleId: string): string {
  return `/mcp/${encodeURIComponent(tenantId)}/${encodeURIComponent(bundleId)}`;
}

function readTelemetryScopeQuery(url: URL): {
  readonly contractName?: string;
  readonly contractRevision?: string;
  readonly bundleId?: string;
} {
  const rawContract = url.searchParams.get("contract")?.trim();
  const rawRevision = url.searchParams.get("revision")?.trim();
  const rawBundle = url.searchParams.get("bundle")?.trim();
  const contractName =
    rawContract && rawContract.length > 0 ? rawContract : undefined;
  const contractRevision =
    rawRevision && rawRevision.length > 0 ? rawRevision : undefined;
  const bundleId =
    rawBundle && rawBundle.length > 0
      ? rawBundle
      : contractName?.startsWith("bundle:")
        ? contractName.slice("bundle:".length)
        : undefined;
  const resolvedContract =
    contractName ?? (bundleId !== undefined ? `bundle:${bundleId}` : undefined);
  return {
    ...(resolvedContract !== undefined
      ? { contractName: resolvedContract }
      : {}),
    ...(contractRevision !== undefined ? { contractRevision } : {}),
    ...(bundleId !== undefined ? { bundleId } : {}),
  };
}

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

const UI_HEADERS: Readonly<Record<string, string>> = {
  ...SECURITY_HEADERS,
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function extractTraceCorrelation(metadata?: Record<string, unknown>): {
  readonly traceId?: string;
  readonly spanId?: string;
} {
  if (!metadata || typeof metadata !== "object") return {};
  let traceId =
    typeof metadata.traceId === "string" ? metadata.traceId : undefined;
  let spanId =
    typeof metadata.spanId === "string" ? metadata.spanId : undefined;

  if ((!traceId || !spanId) && typeof metadata.traceparent === "string") {
    const parts = metadata.traceparent.split("-");
    if (parts.length >= 4) {
      if (!traceId && parts[1]?.length === 32) traceId = parts[1];
      if (!spanId && parts[2]?.length === 16) spanId = parts[2];
    }
  }

  return {
    ...(traceId ? { traceId } : {}),
    ...(spanId ? { spanId } : {}),
  };
}

function formatTelemetryEvent(event: TelemetryEvent): TelemetryEventResponse {
  const correlation = extractTraceCorrelation(event.metadata);
  const redactedMetadata = event.metadata
    ? (redactValue(event.metadata) as Record<string, unknown>)
    : undefined;

  return {
    id: event.id,
    timestamp: event.timestamp,
    ...(event.tenantId !== undefined ? { tenantId: event.tenantId } : {}),
    ...(event.toolName !== undefined ? { toolName: event.toolName } : {}),
    ...(event.contractName !== undefined
      ? { contractName: event.contractName }
      : {}),
    ...(event.contractRevision !== undefined
      ? { contractRevision: event.contractRevision }
      : {}),
    ...(event.bundleId !== undefined ? { bundleId: event.bundleId } : {}),
    ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
    ...(event.isError !== undefined ? { isError: event.isError } : {}),
    ...(event.errorCode !== undefined ? { errorCode: event.errorCode } : {}),
    ...(event.cached !== undefined ? { cached: event.cached } : {}),
    ...(event.tokenCount !== undefined ? { tokenCount: event.tokenCount } : {}),
    ...correlation,
    ...(redactedMetadata !== undefined ? { metadata: redactedMetadata } : {}),
  };
}

export function computeTelemetryMetrics(
  events: readonly TelemetryEvent[],
  since: number,
  until: number,
): TelemetryMetricsResponse {
  const totalRequests = events.length;
  let totalErrors = 0;
  let totalCached = 0;
  let totalTokens = 0;
  const durations: number[] = [];

  const toolStats = new Map<
    string,
    {
      requests: number;
      errors: number;
      cached: number;
      tokens: number;
      durations: number[];
    }
  >();

  for (const event of events) {
    if (event.isError) totalErrors++;
    if (event.cached) totalCached++;
    if (typeof event.tokenCount === "number" && event.tokenCount > 0) {
      totalTokens += event.tokenCount;
    }
    if (typeof event.durationMs === "number" && event.durationMs >= 0) {
      durations.push(event.durationMs);
    }

    const tool = event.toolName || "unknown";
    let stats = toolStats.get(tool);
    if (!stats) {
      stats = {
        requests: 0,
        errors: 0,
        cached: 0,
        tokens: 0,
        durations: [],
      };
      toolStats.set(tool, stats);
    }
    stats.requests++;
    if (event.isError) stats.errors++;
    if (event.cached) stats.cached++;
    if (typeof event.tokenCount === "number") stats.tokens += event.tokenCount;
    if (typeof event.durationMs === "number")
      stats.durations.push(event.durationMs);
  }

  durations.sort((a, b) => a - b);
  const percentile = (p: number): number => {
    if (durations.length === 0) return 0;
    const index = Math.ceil((p / 100) * durations.length) - 1;
    return durations[Math.max(0, Math.min(index, durations.length - 1))] ?? 0;
  };

  const avgDurationMs =
    durations.length > 0
      ? Math.round(
          (durations.reduce((acc, v) => acc + v, 0) / durations.length) * 10,
        ) / 10
      : 0;

  const errorRate =
    totalRequests > 0
      ? Math.round((totalErrors / totalRequests) * 1000) / 1000
      : 0;
  const cacheHitRatio =
    totalRequests > 0
      ? Math.round((totalCached / totalRequests) * 1000) / 1000
      : 0;
  const avgTokensPerRequest =
    totalRequests > 0 ? Math.round(totalTokens / totalRequests) : 0;

  const summary: TelemetryMetricsSummary = {
    totalRequests,
    totalErrors,
    errorRate,
    totalCached,
    cacheHitRatio,
    totalTokens,
    avgTokensPerRequest,
    p50DurationMs: percentile(50),
    p95DurationMs: percentile(95),
    p99DurationMs: percentile(99),
    avgDurationMs,
  };

  const byTool: TelemetryToolMetrics[] = [...toolStats.entries()]
    .map(([toolName, stats]) => {
      const avg =
        stats.durations.length > 0
          ? Math.round(
              (stats.durations.reduce((a, b) => a + b, 0) /
                stats.durations.length) *
                10,
            ) / 10
          : 0;
      return {
        toolName,
        requests: stats.requests,
        errors: stats.errors,
        cached: stats.cached,
        tokens: stats.tokens,
        avgDurationMs: avg,
      };
    })
    .sort((a, b) => b.requests - a.requests);

  interface MutableBucket {
    bucketStart: number;
    bucketEnd: number;
    requests: number;
    errors: number;
    cached: number;
    tokens: number;
  }
  const bucketCount = 12;
  const windowDuration = Math.max(1, until - since);
  const bucketSize = Math.max(1, Math.ceil(windowDuration / bucketCount));
  const buckets: MutableBucket[] = [];

  for (let i = 0; i < bucketCount; i++) {
    const bStart = since + i * bucketSize;
    const bEnd = Math.min(until, bStart + bucketSize);
    buckets.push({
      bucketStart: bStart,
      bucketEnd: bEnd,
      requests: 0,
      errors: 0,
      cached: 0,
      tokens: 0,
    });
  }

  for (const event of events) {
    if (event.timestamp < since || event.timestamp > until) continue;
    const bucketIndex = Math.min(
      bucketCount - 1,
      Math.max(0, Math.floor((event.timestamp - since) / bucketSize)),
    );
    const b = buckets[bucketIndex];
    if (b) {
      b.requests++;
      if (event.isError) b.errors++;
      if (event.cached) b.cached++;
      if (typeof event.tokenCount === "number") b.tokens += event.tokenCount;
    }
  }

  return {
    ok: true,
    window: { since, until },
    summary,
    byTool,
    timeSeries: buckets,
  };
}

function createDefaultTokenizer(): Tokenizer {
  return {
    id: "approximate-chars-ratio-4",
    measurement: "estimate",
    count(text: string): number {
      if (!text) return 0;
      return Math.ceil(text.length / 4);
    },
  };
}

/**
 * Self-hosted admin surface for versioned declarative HTTP descriptors.
 *
 * It validates descriptor sets against a bound contract's credential scheme
 * map, lowers them statically for preview, persists revision history, and
 * publishes them through the existing `DynamicGateway`. Publishing reuses the
 * gateway's tenant isolation, revision history, destination policy, and audit
 * path; the admin package adds authentication, tenant scoping, durable
 * descriptor revisions, restore, rollback, and an operator UI. It never
 * executes an upstream request and never sees a credential value.
 */
export class DeclarativeAdmin {
  readonly #gateway: DynamicGateway;
  readonly #tokens: DeclarativeAdminOptions["tokens"];
  readonly #bindings: Map<string, DeclarativeAdminContractBinding>;
  readonly #sourceStore: SpecSourceStore;
  readonly #maxRequestBytes: number;
  readonly #now: () => number;
  readonly #auditSink: DeclarativeAdminOptions["auditSink"];
  readonly #logger: DeclarativeAdminOptions["logger"];
  readonly #store: DescriptorRevisionStore;
  readonly #storageDriver: StorageDriver | undefined;
  readonly #bundleExporter: DeclarativeAdminBundleExporter | undefined;
  readonly #configPath: string | undefined;
  readonly #configObject: unknown | undefined;
  readonly #serverName: string | undefined;
  readonly #onConfigSync: DeclarativeAdminOptions["onConfigSync"];
  readonly #transport: DeclarativeAdminOptions["transport"];
  readonly #resolveHost: DeclarativeAdminOptions["resolveHost"];
  readonly #tokenizer: Tokenizer;

  constructor(options: DeclarativeAdminOptions) {
    if (typeof options !== "object" || options === null) {
      throw new TypeError("DeclarativeAdmin requires an options object");
    }
    if (
      !options.gateway ||
      typeof options.gateway.publishContract !== "function" ||
      typeof options.gateway.getRegistry !== "function"
    ) {
      throw new TypeError(
        "DeclarativeAdmin requires a DynamicGateway with publishContract() and getRegistry()",
      );
    }

    const tokens = options.tokens;
    if (!Array.isArray(tokens) || tokens.length === 0) {
      throw new TypeError(
        "DeclarativeAdmin requires at least one configured bearer token",
      );
    }
    // Token validation lives in auth.ts so the handler and tests share it.
    validateAdminTokens(tokens);

    const maxRequestBytes =
      options.maxRequestBytes ?? MAX_DECLARATIVE_ADMIN_REQUEST_BYTES;
    if (
      !Number.isInteger(maxRequestBytes) ||
      maxRequestBytes < MIN_BODY_LIMIT ||
      maxRequestBytes > MAX_BODY_LIMIT
    ) {
      throw new TypeError(
        `maxRequestBytes must be an integer between ${MIN_BODY_LIMIT} and ${MAX_BODY_LIMIT}`,
      );
    }

    this.#gateway = options.gateway;
    this.#tokens = Object.freeze([...tokens]);
    this.#bindings = new Map(buildBindingIndex(options.contracts ?? []));
    this.#sourceStore = new KvSpecSourceStore(options.storageDriver);
    this.#maxRequestBytes = maxRequestBytes;
    this.#now = options.now ?? Date.now;
    this.#auditSink = options.auditSink;
    this.#logger = options.logger;
    this.#store = options.repository ?? new InMemoryDescriptorRevisionStore();
    this.#storageDriver = options.storageDriver;
    this.#bundleExporter = options.bundleExporter;
    this.#configPath = options.configPath;
    this.#configObject = options.configObject;
    this.#serverName = options.serverName;
    this.#onConfigSync = options.onConfigSync;
    this.#transport = options.transport;
    this.#resolveHost = options.resolveHost;
    this.#tokenizer = options.tokenizer ?? createDefaultTokenizer();
    if (
      typeof this.#store !== "object" ||
      this.#store === null ||
      typeof this.#store.listRevisions !== "function" ||
      typeof this.#store.getActive !== "function" ||
      typeof this.#store.createRevision !== "function" ||
      typeof this.#store.activateRevision !== "function" ||
      typeof this.#store.recordGatewayRevision !== "function" ||
      typeof this.#store.failRevision !== "function"
    ) {
      throw new TypeError(
        "DeclarativeAdmin repository must implement the DescriptorRevisionStore interface",
      );
    }
  }

  /** The configured revision store, for startup diagnostics. */
  get storeKind(): string {
    return this.#store.kind;
  }

  /** The configured storage driver, if any. */
  get storageDriver(): StorageDriver | undefined {
    return this.#storageDriver;
  }

  /** The configured configuration file path, if any. */
  get configPath(): string | undefined {
    return this.#configPath;
  }

  get gateway(): DynamicGateway {
    return this.#gateway;
  }

  get store(): DescriptorRevisionStore {
    return this.#store;
  }

  get bindings(): ReadonlyMap<string, DeclarativeAdminContractBinding> {
    return this.#bindings;
  }

  get tokenizer(): Tokenizer {
    return this.#tokenizer;
  }

  get onConfigSync(): DeclarativeAdminOptions["onConfigSync"] {
    return this.#onConfigSync;
  }

  get transport(): DeclarativeAdminOptions["transport"] {
    return this.#transport;
  }

  get resolveHost(): DeclarativeAdminOptions["resolveHost"] {
    return this.#resolveHost;
  }

  get now(): () => number {
    return this.#now;
  }

  get tokens(): DeclarativeAdminOptions["tokens"] {
    return this.#tokens;
  }

  async emitAuditRecord(event: DeclarativeAdminAuditEvent): Promise<void> {
    await this.emitAudit(event);
  }

  async publishDescriptors(
    binding: DeclarativeAdminContractBinding,
    parsed: readonly ParsedDeclarativeTool[],
    publisherId: string,
    rollbackOf?: string,
  ): Promise<DeclarativeAdminPublishedRevision> {
    return await this.publishParsedDescriptors(
      binding,
      parsed,
      publisherId,
      rollbackOf,
    );
  }

  createMetaTools(options?: MetaMcpToolsOptions): ToolDefinition[] {
    return createMetaMcpTools(this, options);
  }

  /**
   * Generates a telemetry-driven diagnostic report containing performance analysis,
   * token bloat identification, cache opportunities, and concrete optimization hints.
   */
  async getDiagnostics(
    options: {
      tenantId?: string | undefined;
      contractName?: string | undefined;
      toolName?: string | undefined;
      windowMs?: number | undefined;
      analyzerOptions?: DiagnosticAnalyzerOptions | undefined;
    } = {},
  ): Promise<DiagnosticReport> {
    const targetBindings = [...this.#bindings.values()].filter((b) => {
      if (options.tenantId && b.tenantId !== options.tenantId) return false;
      if (options.contractName && b.contractName !== options.contractName)
        return false;
      return true;
    });

    const diagnosticDescriptors: ToolDiagnosticDescriptor[] = [];
    for (const b of targetBindings) {
      const active = await this.#store
        .getActive(b.tenantId, b.contractName)
        .catch(() => undefined);
      const activeGw = this.#gateway
        .getRegistry()
        .getActiveRevision(b.tenantId, b.contractName);
      const descriptors =
        active?.descriptors ??
        (activeGw?.metadata?.descriptorSet as
          readonly DeclarativeToolDescriptor[] | undefined) ??
        [];
      for (const d of descriptors) {
        if (options.toolName && d.name !== options.toolName) continue;
        diagnosticDescriptors.push({
          contractName: b.contractName,
          name: d.name,
          method: d.request.method,
          requestMethod: d.request.method,
          policy: {
            cacheTtlSeconds: d.policy?.cacheTtlSeconds,
            maxOutputTokens: d.policy?.maxOutputTokens,
            outputFields: d.policy?.outputFields,
            timeoutMs: d.policy?.timeoutMs,
          },
          inputSchema: d.inputSchema as Record<string, unknown> | undefined,
        });
      }
    }

    const now = this.#now();
    const windowMs = options.windowMs ?? 3_600_000;
    let events: TelemetryEvent[] = [];
    if (this.#storageDriver) {
      const ring = this.#storageDriver.getTelemetryRingBuffer();
      events = await ring.query({
        ...(options.tenantId ? { tenantId: options.tenantId } : {}),
        ...(options.toolName ? { toolName: options.toolName } : {}),
        since: now - windowMs,
        until: now,
        limit: 10_000,
      });
    }

    return analyzeTelemetryDiagnostics(events, {
      now,
      windowMs,
      tenantId: options.tenantId,
      descriptors: diagnosticDescriptors,
      ...options.analyzerOptions,
    });
  }

  /**
   * Submits a new draft proposal for a contract containing proposed tool descriptors.
   * Does NOT mutate active runtime gateway state.
   */
  async createProposal(options: {
    tenantId: string;
    contractName: string;
    descriptors: readonly unknown[];
    proposedBy: string;
    proposalReason?: string | undefined;
    estimatedTokenSavings?: number | undefined;
    tokenId?: string | undefined;
  }): Promise<{
    summary: DeclarativeAdminStoredRevisionSummary;
    diff: ProposalDiffReport;
  }> {
    const binding = this.#bindings.get(
      bindingKey(options.tenantId, options.contractName),
    );
    if (binding === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_CONTRACT_UNKNOWN",
        404,
        `No admin binding is configured for tenant '${options.tenantId}' and contract '${options.contractName}'`,
      );
    }

    const { evaluation, parsed } = evaluateDescriptorSet({
      descriptors: options.descriptors,
      authSchemes: binding.authSchemes,
    });
    if (!evaluation.valid) {
      throw new DeclarativeAdminError(
        "ADMIN_DESCRIPTOR_INVALID",
        400,
        "Proposed descriptors failed validation",
        evaluation.diagnostics.flatMap((d) => d.issues),
      );
    }

    const validatedDescriptors: readonly DeclarativeToolDescriptor[] =
      parsed.map((tool) => tool.descriptor);

    const activeRecord = await this.readStore(() =>
      this.#store.getActive(binding.tenantId, binding.contractName),
    ).catch(() => undefined);
    const activeGateway = this.#gateway
      .getRegistry()
      .getActiveRevision(binding.tenantId, binding.contractName);
    const activeDescriptors =
      activeRecord?.descriptors ??
      (activeGateway?.metadata?.descriptorSet as
        readonly DeclarativeToolDescriptor[] | undefined) ??
      [];

    const toolRevisions = parsed.map((tool) => ({
      name: tool.descriptor.name,
      revision: tool.revision,
    }));
    const toolsetHash = descriptorToolsetHash(toolRevisions);
    const createdAt = this.#now();
    const revisionId = createDescriptorRevisionId(
      binding.tenantId,
      binding.contractName,
      toolsetHash,
      createdAt,
    );

    const diff = computeProposalDiffAndSavings(
      activeDescriptors,
      validatedDescriptors,
      {
        proposalRevisionId: revisionId,
        activeRevisionId: activeRecord?.revisionId ?? activeGateway?.revisionId,
        tenantId: binding.tenantId,
        contractName: binding.contractName,
      },
    );

    const estimatedSavings =
      options.estimatedTokenSavings ?? diff.estimatedTotalTokensSavedPerCall;

    const record: StoredDescriptorRevision = {
      revisionId,
      tenantId: binding.tenantId,
      contractName: binding.contractName,
      createdAt,
      status: "proposal",
      toolsetHash,
      descriptors: validatedDescriptors,
      toolRevisions,
      proposedBy: options.proposedBy,
      ...(options.proposalReason !== undefined
        ? { proposalReason: options.proposalReason }
        : {}),
      estimatedTokenSavings: estimatedSavings,
    };

    try {
      await this.#store.createRevision(record);
    } catch (error) {
      throw mapStoreFailure(error);
    }

    await this.emitAudit({
      type: "admin_proposal_created",
      timestamp: createdAt,
      route: `proposals/${binding.contractName}`,
      tokenId: options.tokenId ?? options.proposedBy,
      tenantId: binding.tenantId,
      contractName: binding.contractName,
      revisionId,
      toolCount: record.descriptors.length,
      reason: options.proposalReason ?? `proposal_by:${options.proposedBy}`,
    });

    return {
      summary: toStoredRevisionSummary(record),
      diff,
    };
  }

  /**
   * Fetches a proposal and its diff against the active contract descriptors.
   */
  async getProposalDiff(
    tenantId: string,
    contractName: string,
    revisionId: string,
  ): Promise<{
    proposal: DeclarativeAdminStoredRevisionSummary;
    diff: ProposalDiffReport;
  }> {
    const binding = this.#bindings.get(bindingKey(tenantId, contractName));
    if (binding === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_CONTRACT_UNKNOWN",
        404,
        `No admin binding is configured for tenant '${tenantId}' and contract '${contractName}'`,
      );
    }

    const record = await this.readStore(() =>
      this.#store.getRevision(tenantId, contractName, revisionId),
    );
    if (record === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Proposal '${revisionId}' was not found for this contract`,
      );
    }

    const activeRecord = await this.readStore(() =>
      this.#store.getActive(binding.tenantId, binding.contractName),
    ).catch(() => undefined);
    const activeGateway = this.#gateway
      .getRegistry()
      .getActiveRevision(binding.tenantId, binding.contractName);
    const activeDescriptors =
      activeRecord?.descriptors ??
      (activeGateway?.metadata?.descriptorSet as
        readonly DeclarativeToolDescriptor[] | undefined) ??
      [];

    const diff = computeProposalDiffAndSavings(
      activeDescriptors,
      record.descriptors,
      {
        proposalRevisionId: record.revisionId,
        activeRevisionId: activeRecord?.revisionId ?? activeGateway?.revisionId,
        tenantId,
        contractName,
      },
    );

    return {
      proposal: toStoredRevisionSummary(record),
      diff,
    };
  }

  /**
   * Approves a pending proposal and atomically activates it on the DynamicGateway.
   */
  async approveProposal(options: {
    tenantId: string;
    contractName: string;
    revisionId: string;
    reviewedBy: string;
    comment?: string | undefined;
    tokenId?: string | undefined;
  }): Promise<{
    ok: boolean;
    revisionId: string;
    gatewayRevisionId: string;
    toolCount: number;
    status: "active";
  }> {
    const binding = this.#bindings.get(
      bindingKey(options.tenantId, options.contractName),
    );
    if (binding === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_CONTRACT_UNKNOWN",
        404,
        `No admin binding is configured for tenant '${options.tenantId}' and contract '${options.contractName}'`,
      );
    }

    const target = await this.readStore(() =>
      this.#store.getRevision(
        options.tenantId,
        options.contractName,
        options.revisionId,
      ),
    );
    if (target === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Proposal '${options.revisionId}' was not found for this contract`,
      );
    }
    if (target.status !== "proposal" && target.status !== "draft") {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_CONFLICT",
        409,
        `Revision '${options.revisionId}' is ${target.status}, not a pending proposal`,
      );
    }

    const { evaluation, parsed } = evaluateDescriptorSet({
      descriptors: target.descriptors,
      authSchemes: binding.authSchemes,
    });
    if (!evaluation.valid) {
      throw new DeclarativeAdminError(
        "ADMIN_DESCRIPTOR_INVALID",
        400,
        "Proposed descriptors failed validation",
        evaluation.diagnostics.flatMap((d) => d.issues),
      );
    }

    const tools = this.buildTools(binding, parsed);

    let gatewayRevision: ContractRevision;
    try {
      gatewayRevision = await this.#gateway.publishContract({
        tenantId: binding.tenantId,
        contractName: binding.contractName,
        tools,
        destinationPolicy: binding.destinationPolicy,
        ...(binding.limits === undefined ? {} : { limits: binding.limits }),
        metadata: {
          source: "declarative",
          descriptorVersion: 1,
          descriptorSet: target.descriptors,
          approvedProposal: options.revisionId,
          reviewedBy: options.reviewedBy,
        },
      });
    } catch (error) {
      throw mapGatewayFailure(error);
    }

    try {
      await this.#store.approveProposal(
        binding.tenantId,
        binding.contractName,
        options.revisionId,
        gatewayRevision.revisionId,
        options.reviewedBy,
        options.comment,
      );
    } catch (error) {
      throw mapStoreFailure(error);
    }

    await this.emitAudit({
      type: "admin_proposal_approved",
      timestamp: this.#now(),
      route: `proposals/${binding.contractName}/${options.revisionId}/approve`,
      tokenId: options.tokenId ?? options.reviewedBy,
      tenantId: binding.tenantId,
      contractName: binding.contractName,
      revisionId: options.revisionId,
      gatewayRevisionId: gatewayRevision.revisionId,
      toolCount: target.descriptors.length,
      reason: options.comment ?? `approved_by:${options.reviewedBy}`,
    });

    return {
      ok: true,
      revisionId: options.revisionId,
      gatewayRevisionId: gatewayRevision.revisionId,
      toolCount: target.descriptors.length,
      status: "active",
    };
  }

  /**
   * Rejects a pending proposal. Active runtime gateway state is untouched.
   */
  async rejectProposal(options: {
    tenantId: string;
    contractName: string;
    revisionId: string;
    reviewedBy: string;
    reason?: string | undefined;
    tokenId?: string | undefined;
  }): Promise<{
    ok: boolean;
    revisionId: string;
    status: "rejected";
  }> {
    const binding = this.#bindings.get(
      bindingKey(options.tenantId, options.contractName),
    );
    if (binding === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_CONTRACT_UNKNOWN",
        404,
        `No admin binding is configured for tenant '${options.tenantId}' and contract '${options.contractName}'`,
      );
    }

    const target = await this.readStore(() =>
      this.#store.getRevision(
        options.tenantId,
        options.contractName,
        options.revisionId,
      ),
    );
    if (target === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Proposal '${options.revisionId}' was not found for this contract`,
      );
    }
    if (target.status !== "proposal" && target.status !== "draft") {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_CONFLICT",
        409,
        `Revision '${options.revisionId}' is ${target.status}, not a pending proposal`,
      );
    }

    try {
      await this.#store.rejectProposal(
        binding.tenantId,
        binding.contractName,
        options.revisionId,
        options.reviewedBy,
        options.reason,
      );
    } catch (error) {
      throw mapStoreFailure(error);
    }

    await this.emitAudit({
      type: "admin_proposal_rejected",
      timestamp: this.#now(),
      route: `proposals/${binding.contractName}/${options.revisionId}/reject`,
      tokenId: options.tokenId ?? options.reviewedBy,
      tenantId: binding.tenantId,
      contractName: binding.contractName,
      revisionId: options.revisionId,
      toolCount: target.descriptors.length,
      reason: options.reason ?? `rejected_by:${options.reviewedBy}`,
    });

    return {
      ok: true,
      revisionId: options.revisionId,
      status: "rejected",
    };
  }

  /** List curated bundles for a tenant. */
  listBundles(tenantId: string): DeclarativeAdminBundleSummary[] {
    return this.listBundleIds(tenantId)
      .map((id) => this.describeBundle(tenantId, id))
      .filter(
        (bundle): bundle is DeclarativeAdminBundleDetail =>
          bundle !== undefined,
      )
      .map((bundle) => ({
        id: bundle.id,
        tenantId: bundle.tenantId,
        contractName: bundle.contractName,
        status: bundle.status,
        ...(bundle.activeRevisionId !== undefined
          ? { activeRevisionId: bundle.activeRevisionId }
          : {}),
        latestRevisionId: bundle.latestRevisionId,
        maxTools: bundle.maxTools,
        definition: bundle.definition,
        toolCount: bundle.toolCount,
        tools: bundle.tools,
        destination: bundle.destination,
        requiredScopes: bundle.requiredScopes,
      }));
  }

  /** Read one curated bundle with its revision history and pending proposals. */
  getBundle(
    tenantId: string,
    bundleId: string,
  ): DeclarativeAdminBundleDetail | undefined {
    return this.describeBundle(tenantId, bundleId);
  }

  /** Preview the exact tools/list declaration and policy of a bundle selection. */
  previewBundle(
    tenantId: string,
    input: {
      readonly id: string;
      readonly tools: readonly BundleToolReference[];
      readonly maxTools?: number | undefined;
    },
  ): DeclarativeAdminBundlePreview {
    let resolved: ResolvedBundleSelection;
    try {
      resolved = resolveBundleSelection(this.#gateway.getRegistry(), {
        tenantId,
        id: input.id,
        tools: input.tools,
        ...(input.maxTools !== undefined ? { maxTools: input.maxTools } : {}),
      });
    } catch (error) {
      throw mapGatewayFailure(error);
    }
    const tools = resolved.tools.map((tool, index) => {
      const entry = resolved.definition.tools[index]!;
      return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        sourceContract: entry.contract,
        sourceTool: entry.tool,
        sourceRevisionId: entry.revisionId,
        requiredScopes: [...(tool.operation.requiredScopes ?? [])],
        ...(tool.output?.fields !== undefined
          ? { projection: tool.output.fields }
          : entry.projection !== undefined
            ? { projection: entry.projection }
            : {}),
        ...(tool.cache !== undefined
          ? { cache: tool.cache }
          : entry.cache !== undefined
            ? { cache: entry.cache }
            : {}),
      };
    });
    const estimatedDeclarationTokens = tools.reduce(
      (total, tool) =>
        total +
        this.#tokenizer.count(
          JSON.stringify({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          }),
        ),
      0,
    );
    return {
      ok: true,
      tenantId,
      id: input.id,
      contractName: resolved.contractName,
      maxTools: resolved.definition.maxTools,
      toolCount: tools.length,
      tools,
      destination: {
        baseUrl: resolved.destinationPolicy.baseUrl,
        allowedHosts: [...resolved.destinationPolicy.allowedHosts],
      },
      requiredScopes: [...resolved.requiredScopes],
      sourceRevisionIds: [
        ...new Set(resolved.definition.tools.map((entry) => entry.revisionId)),
      ],
      estimatedDeclarationTokens,
      tokenizerId: this.#tokenizer.id,
    };
  }

  /** Publish a bundle directly and record an audit event. */
  async publishBundle(
    tenantId: string,
    input: {
      readonly id: string;
      readonly tools: readonly BundleToolReference[];
      readonly maxTools?: number | undefined;
      readonly autoActivate?: boolean | undefined;
    },
    options: { tokenId?: string | undefined; route?: string | undefined } = {},
  ): Promise<DeclarativeAdminBundleDetail> {
    let revision: ContractRevision;
    try {
      revision = await this.#gateway.publishBundle({ tenantId, ...input });
    } catch (error) {
      throw mapGatewayFailure(error);
    }
    const bundle = this.requireBundle(tenantId, input.id);
    await this.emitAudit({
      type: "admin_bundle_publish",
      timestamp: this.#now(),
      route: options.route ?? "bundles",
      tokenId: options.tokenId ?? "admin",
      tenantId,
      contractName: bundle.contractName,
      gatewayRevisionId: revision.revisionId,
      toolCount: revision.tools.length,
    });
    return bundle;
  }

  async hasPersistedSpecSource(
    tenantId: string,
    contractName: string,
  ): Promise<boolean> {
    return (
      (await this.#sourceStore.getSource(tenantId, contractName)) !== undefined
    );
  }

  /**
   * Imports a configured OpenAPI source into the source store and gateway.
   * Used by Studio startup to materialize configured contracts before restore.
   */
  async importSpecSource(input: {
    readonly tenantId: string;
    readonly contractName: string;
    readonly content: string;
    readonly destinationPolicy: ContractDestinationPolicy;
    readonly limits?: ContractLimits | undefined;
    readonly strict?: boolean | undefined;
    readonly activate?: boolean | undefined;
    readonly sourceKind?: DeclarativeAdminSpecSourceKind | undefined;
    readonly specUrl?: string | undefined;
  }): Promise<{
    readonly tenantId: string;
    readonly contractName: string;
    readonly revisionId: string;
    readonly status: "draft" | "active";
  }> {
    if (!CONTRACT_NAME.test(input.contractName)) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        `Source contract name '${input.contractName}' is invalid`,
      );
    }
    const strict = input.strict ?? true;
    const compiled = compileOpenApi(input.content, { strict });
    if (!compiled.ok || compiled.tools.length === 0) {
      throw new DeclarativeAdminError(
        "ADMIN_SPEC_INVALID",
        422,
        compiled.ok
          ? "OpenAPI specification does not define any usable operations"
          : "OpenAPI specification failed compilation",
        [],
        [],
        { diagnostics: compiled.diagnostics },
      );
    }
    const tools: DeclarativeAdminSpecToolSummary[] = compiled.tools.map(
      (tool) => ({
        name: tool.name,
        description: tool.description,
        method: tool.method,
        path: tool.path,
        readOnly: tool.readOnly,
        deprecated: tool.deprecated,
        requiredScopes: [
          ...new Set(
            tool.security.flatMap((requirement) =>
              Object.values(requirement).flat(),
            ),
          ),
        ],
      }),
    );
    const key = bindingKey(input.tenantId, input.contractName);
    let binding = this.#bindings.get(key);
    if (binding === undefined) {
      binding = {
        tenantId: input.tenantId,
        contractName: input.contractName,
        destinationPolicy: input.destinationPolicy,
        ...(input.limits !== undefined ? { limits: input.limits } : {}),
      };
    }
    let revision: ContractRevision;
    try {
      revision = await this.#gateway.publishContract({
        tenantId: input.tenantId,
        contractName: input.contractName,
        source: input.content,
        strict,
        destinationPolicy: binding.destinationPolicy,
        ...(binding.limits === undefined ? {} : { limits: binding.limits }),
        ...(binding.credentialProvider === undefined
          ? {}
          : {
              authConfig: {
                credentialProvider: binding.credentialProvider,
              },
            }),
        metadata: {
          source: "spec_intake",
          specKind: input.sourceKind ?? "content",
          ...(input.specUrl === undefined ? {} : { specUrl: input.specUrl }),
          strict,
          specSourceHash: compiled.sourceHash,
          specContractRevision: compiled.contractRevision,
          toolSummaries: tools,
          diagnostics: compiled.diagnostics,
        },
        autoActivate: input.activate === true,
      });
    } catch (error) {
      throw mapGatewayFailure(error);
    }
    this.#bindings.set(key, binding);
    await this.#sourceStore.upsertRevision({
      tenantId: input.tenantId,
      contractName: input.contractName,
      destinationPolicy: binding.destinationPolicy,
      ...(binding.limits === undefined ? {} : { limits: binding.limits }),
      revision: {
        revisionId: revision.revisionId,
        createdAt: revision.createdAt,
        sourceKind: input.sourceKind ?? "content",
        ...(input.specUrl === undefined ? {} : { specUrl: input.specUrl }),
        strict,
        sourceHash: compiled.sourceHash,
        contractRevision: compiled.contractRevision,
        toolCount: tools.length,
        tools,
        diagnostics: compiled.diagnostics,
      },
      content: input.content,
      ...(revision.status === "active"
        ? { activeRevisionId: revision.revisionId }
        : {}),
    });
    return {
      tenantId: input.tenantId,
      contractName: input.contractName,
      revisionId: revision.revisionId,
      status: revision.status === "active" ? "active" : "draft",
    };
  }

  /** Snippets scoped to a bundle surface (server name and bundle metadata). */
  async getBundleSnippets(
    tenantId: string,
    bundleId: string,
    options: {
      transport?: "stdio" | "sse" | "http" | undefined;
      sseUrl?: string | undefined;
      remoteUrl?: string | undefined;
      origin?: string | undefined;
    } = {},
  ): Promise<ClientSnippetsResponse & { readonly bundleId: string }> {
    this.requireBundle(tenantId, bundleId);
    const origin = (options.origin ?? "http://127.0.0.1:3341").replace(
      /\/+$/,
      "",
    );
    const bundleUrl = `${origin}${bundleMcpPath(tenantId, bundleId)}`;
    const transport = options.transport ?? "http";
    const snippets = await generateClientExportSnippets({
      serverName: `bundle-${bundleId}`,
      configPath: this.#configPath,
      configObject: this.#configObject,
      transport,
      tokenEnv: true,
      ...(transport === "sse"
        ? { sseUrl: options.sseUrl ?? bundleUrl }
        : { remoteUrl: options.remoteUrl ?? bundleUrl }),
    });
    return { ...snippets, bundleId };
  }

  /** Connection details, client snippets, and export hint for a bundle MCP surface. */
  async getBundleConnection(
    tenantId: string,
    bundleId: string,
    options: {
      readonly origin?: string | undefined;
      readonly transport?: "http" | "sse" | undefined;
      readonly sseUrl?: string | undefined;
    } = {},
  ): Promise<DeclarativeAdminBundleConnection> {
    const bundle = this.requireBundle(tenantId, bundleId);
    const origin = (options.origin ?? "http://127.0.0.1:3341").replace(
      /\/+$/,
      "",
    );
    const path = bundleMcpPath(tenantId, bundleId);
    const url = `${origin}${path}`;
    const transport = options.transport ?? "http";
    const snippetResult = await this.getBundleSnippets(tenantId, bundleId, {
      origin,
      transport,
      ...(transport === "sse"
        ? { sseUrl: options.sseUrl ?? url }
        : { remoteUrl: url }),
    });
    const ready =
      bundle.status === "active" && bundle.activeRevisionId !== undefined;
    const selfHostedUrl = "https://<your-domain>/mcp";
    const selfHostedSnippets = await generateClientExportSnippets({
      serverName: `bundle-${bundleId}`,
      configPath: this.#configPath,
      configObject: this.#configObject,
      transport: "http",
      remoteUrl: selfHostedUrl,
      tokenEnv: true,
    });
    const exportPath = `/api/v1/tenants/${encodeURIComponent(tenantId)}/bundles/${encodeURIComponent(bundleId)}/export`;
    return {
      ok: true,
      tenantId,
      bundleId,
      contractName: bundle.contractName,
      status: bundle.status,
      ready,
      ...(bundle.activeRevisionId !== undefined
        ? { activeRevisionId: bundle.activeRevisionId }
        : {}),
      latestRevisionId: bundle.latestRevisionId,
      toolCount: bundle.toolCount,
      toolNames: bundle.tools.map((tool) => tool.name),
      mcp: {
        url,
        path,
        transport,
        auth: {
          type: "bearer",
          header: "Authorization",
          envVar: "CHAINMCP_TOKEN",
          note: "Send Authorization: Bearer <CHAINMCP_TOKEN>. For local Studio connections, set CHAINMCP_TOKEN to the Studio bearer token shown at startup.",
        },
        test: {
          method: "POST",
          path: `/api/v1/tenants/${encodeURIComponent(tenantId)}/bundles/${encodeURIComponent(bundleId)}/mcp/test`,
        },
      },
      snippets: snippetResult.snippets,
      envInstructions: snippetResult.envInstructions,
      eject: {
        command: `npx chainmcp eject --bundle ${bundleId} --tenant ${tenantId} --output ./bundle-${bundleId}`,
        note: "Self-hosted export requires a gateway config with shared storage and revisionRegistry enabled; the Studio endpoint above is ready immediately.",
      },
      export: {
        path: exportPath,
        downloadUrl: `${origin}${exportPath}`,
        defaultTransport: "http",
        availableTransports: ["http", "stdio"],
        note: "Downloads a self-hosted MCP server archive for the selected revision. The archive excludes Studio admin surfaces and contains only environment-variable placeholders for credentials (CHAINMCP_TOKEN and any upstream auth you configure).",
      },
      selfHosted: {
        baseUrlPlaceholder: selfHostedUrl,
        envVar: "CHAINMCP_TOKEN",
        note: "Replace the placeholder host with your deployed server origin, keep the /mcp path, and set CHAINMCP_TOKEN on both the server and client.",
        snippets: selfHostedSnippets.snippets,
      },
      ...(ready
        ? {}
        : {
            notice: `Bundle '${bundleId}' is '${bundle.status}'. Activate a revision before connecting.`,
          }),
    };
  }

  async exportBundle(
    tenantId: string,
    bundleId: string,
    options: {
      readonly revisionId?: string | undefined;
      readonly transport?: "http" | "stdio" | undefined;
      readonly origin?: string | undefined;
    } = {},
  ): Promise<
    DeclarativeAdminBundleExportResult & {
      readonly revisionId: string;
      readonly toolCount: number;
    }
  > {
    const resolved = this.resolveBundleRevision(
      tenantId,
      bundleId,
      options.revisionId,
    );
    const exporter = this.#bundleExporter;
    if (exporter === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_BUNDLE_EXPORT_UNAVAILABLE",
        501,
        "Bundle export is not configured for this admin surface",
      );
    }
    const revision = resolved.revision!;
    const revisionId = resolved.revisionId as string;
    const definition = readBundleDefinition(revision);
    if (definition === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_BUNDLE_EXPORT_FAILED",
        409,
        `Bundle '${bundleId}' revision '${revisionId}' has no persisted definition`,
      );
    }
    const sourceKeys = new Map<
      string,
      { readonly contractName: string; readonly revisionId: string }
    >();
    for (const entry of definition.tools) {
      sourceKeys.set(`${entry.contract}\u0000${entry.revisionId}`, {
        contractName: entry.contract,
        revisionId: entry.revisionId,
      });
    }
    const sources: DeclarativeAdminBundleExportSource[] = [];
    for (const entry of sourceKeys.values()) {
      const source = await this.#sourceStore.getSource(
        tenantId,
        entry.contractName,
      );
      if (source === undefined) {
        throw new DeclarativeAdminError(
          "ADMIN_BUNDLE_EXPORT_FAILED",
          409,
          `Bundle source '${entry.contractName}' revision '${entry.revisionId}' has no persisted source definition`,
        );
      }
      const storedRevision = source.revisions.find(
        (candidate) => candidate.revisionId === entry.revisionId,
      );
      if (storedRevision === undefined) {
        throw new DeclarativeAdminError(
          "ADMIN_BUNDLE_EXPORT_FAILED",
          409,
          `Bundle source '${entry.contractName}' revision '${entry.revisionId}' is not persisted`,
        );
      }
      const specContent = await this.#sourceStore.getRevisionContent(
        tenantId,
        entry.contractName,
        entry.revisionId,
      );
      if (specContent === undefined) {
        throw new DeclarativeAdminError(
          "ADMIN_BUNDLE_EXPORT_FAILED",
          409,
          `Bundle source '${entry.contractName}' revision '${entry.revisionId}' has no stored OpenAPI content`,
        );
      }
      sources.push({
        contractName: entry.contractName,
        revisionId: entry.revisionId,
        specContent,
        strict: storedRevision.strict,
        destinationPolicy: {
          baseUrl: source.destinationPolicy.baseUrl,
          allowedHosts: [...source.destinationPolicy.allowedHosts],
          ...(source.destinationPolicy.allowInsecureHttp !== undefined
            ? {
                allowInsecureHttp: source.destinationPolicy.allowInsecureHttp,
              }
            : {}),
        },
      });
    }
    const input: DeclarativeAdminBundleExportInput = {
      tenantId,
      bundleId,
      bundleRevisionId: revisionId,
      contractName: resolved.bundle.contractName,
      definition: toEditableBundleDefinition(definition),
      destinationPolicy: {
        baseUrl: revision.destinationPolicy.baseUrl,
        allowedHosts: [...revision.destinationPolicy.allowedHosts],
        ...(revision.destinationPolicy.allowInsecureHttp !== undefined
          ? {
              allowInsecureHttp: revision.destinationPolicy.allowInsecureHttp,
            }
          : {}),
      },
      requiredScopes: this.getBundleRequiredScopes(tenantId, bundleId),
      toolNames: revision.tools.map((tool) => tool.name),
      sources,
      transport: options.transport ?? "http",
      ...(options.origin !== undefined ? { origin: options.origin } : {}),
    };
    let result: DeclarativeAdminBundleExportResult;
    try {
      result = await exporter(input);
    } catch (error) {
      throw new DeclarativeAdminError(
        "ADMIN_BUNDLE_EXPORT_FAILED",
        409,
        `Bundle export failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return {
      ...result,
      contentType: result.contentType ?? "application/zip",
      revisionId,
      toolCount: revision.tools.length,
    };
  }

  /** Lists the active bundle tools through the scoped runtime used by the MCP endpoint. */
  testBundleMcp(
    tenantId: string,
    bundleId: string,
  ): DeclarativeAdminMcpTestResult {
    const bundle = this.requireBundle(tenantId, bundleId);
    const runtime = this.getBundleRuntime(tenantId, bundleId);
    const toolNames = runtime
      .listTools({
        requestId: `admin-mcp-test-${this.#now()}`,
        tenantId,
        principal: {
          id: "admin-mcp-test",
          scopes: this.getBundleRequiredScopes(tenantId, bundleId),
        },
      })
      .map((tool) => tool.name);
    const previewToolNames = bundle.tools.map((tool) => tool.name);
    return {
      ok: true,
      tenantId,
      bundleId,
      transport: "http",
      toolCount: toolNames.length,
      toolNames,
      previewToolNames,
      matchesPreview:
        toolNames.length === previewToolNames.length &&
        toolNames.every((name, index) => name === previewToolNames[index]),
    };
  }

  getBundleRequiredScopes(tenantId: string, bundleId: string): string[] {
    const registry = this.#gateway.getRegistry();
    const active = registry.getActiveRevision(
      tenantId,
      bundleContractName(bundleId),
    );
    if (active === undefined) return [];
    return [
      ...new Set(
        active.tools.flatMap((tool) => tool.operation.requiredScopes ?? []),
      ),
    ];
  }

  getBundleRuntime(tenantId: string, bundleId: string): ToolRuntime {
    const bundle = this.requireBundle(tenantId, bundleId);
    if (bundle.activeRevisionId === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_BUNDLE_NOT_ACTIVE",
        409,
        `Bundle '${bundleId}' is '${bundle.status}' and has no active revision`,
      );
    }
    return this.#gateway.getContractRuntime(
      tenantId,
      bundleContractName(bundleId),
    );
  }

  private resolveBundleRevision(
    tenantId: string,
    bundleId: string,
    revisionId: string | undefined,
    options: { allowAll?: boolean; allowAnyKnown?: boolean } = {},
  ): {
    readonly bundle: DeclarativeAdminBundleDetail;
    readonly revisionId: string | "all";
    readonly revision: ContractRevision | undefined;
  } {
    const bundle = this.requireBundle(tenantId, bundleId);
    if (revisionId === "all" && options.allowAll) {
      return { bundle, revisionId: "all", revision: undefined };
    }
    const targetId =
      revisionId ?? bundle.activeRevisionId ?? bundle.latestRevisionId;
    if (targetId === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Bundle '${bundleId}' has no revisions`,
      );
    }
    const summary = bundle.revisions.find(
      (revision) => revision.revisionId === targetId,
    );
    const revision = this.#gateway.getRegistry().getRevision(targetId);
    if (
      summary === undefined ||
      revision === undefined ||
      revision.tenantId !== tenantId ||
      revision.contractName !== bundle.contractName
    ) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Revision '${targetId}' was not found for bundle '${bundleId}'`,
      );
    }
    return { bundle, revisionId: targetId, revision };
  }

  private async queryBundleEvents(
    tenantId: string,
    bundleId: string,
    options: {
      readonly revisionId?: string | "all" | undefined;
      readonly toolName?: string | undefined;
      readonly isError?: boolean | undefined;
      readonly since: number;
      readonly until: number;
      readonly limit?: number | undefined;
      readonly offset?: number | undefined;
      readonly order?: "asc" | "desc" | undefined;
    },
  ): Promise<TelemetryEvent[]> {
    if (!this.#storageDriver) return [];
    const ringBuffer = this.#storageDriver.getTelemetryRingBuffer();
    return await ringBuffer.query({
      tenantId,
      contractName: bundleContractName(bundleId),
      ...(options.revisionId !== undefined && options.revisionId !== "all"
        ? { contractRevision: options.revisionId }
        : {}),
      ...(options.toolName !== undefined ? { toolName: options.toolName } : {}),
      ...(options.isError !== undefined ? { isError: options.isError } : {}),
      since: options.since,
      until: options.until,
      limit: options.limit ?? 10_000,
      ...(options.offset !== undefined ? { offset: options.offset } : {}),
      order: options.order ?? "asc",
    });
  }

  private revisionToolNames(
    bundle: DeclarativeAdminBundleDetail,
    revisionId: string | "all",
  ): string[] {
    if (revisionId === "all") {
      return [...new Set(bundle.revisions.flatMap((r) => r.toolNames))].sort();
    }
    const summary = bundle.revisions.find(
      (revision) => revision.revisionId === revisionId,
    );
    return [...(summary?.toolNames ?? bundle.tools.map((t) => t.name))];
  }

  async getBundleMetrics(
    tenantId: string,
    bundleId: string,
    options: {
      revisionId?: string | "all" | undefined;
      since?: number | undefined;
      until?: number | undefined;
      windowMs?: number | undefined;
      toolName?: string | undefined;
    } = {},
  ): Promise<DeclarativeAdminBundleMetricsResponse> {
    const resolved = this.resolveBundleRevision(
      tenantId,
      bundleId,
      options.revisionId,
      { allowAll: true },
    );
    const now = this.#now();
    const until = options.until ?? now;
    const since =
      options.since ?? until - Math.max(1_000, options.windowMs ?? 3_600_000);
    const events = await this.queryBundleEvents(tenantId, bundleId, {
      revisionId: resolved.revisionId,
      ...(options.toolName !== undefined ? { toolName: options.toolName } : {}),
      since,
      until,
      limit: 10_000,
    });
    const metrics = computeTelemetryMetrics(events, since, until);
    const toolNames = this.revisionToolNames(
      resolved.bundle,
      resolved.revisionId,
    );
    const lastUsedByTool: Record<string, number> = {};
    for (const event of events) {
      if (event.toolName === undefined) continue;
      const previous = lastUsedByTool[event.toolName] ?? 0;
      if (event.timestamp > previous) {
        lastUsedByTool[event.toolName] = event.timestamp;
      }
    }
    const usedTools = new Set(metrics.byTool.map((tool) => tool.toolName));
    return {
      ok: true,
      tenantId,
      bundleId,
      contractName: resolved.bundle.contractName,
      revisionId: resolved.revisionId,
      ...(resolved.bundle.activeRevisionId !== undefined
        ? { activeRevisionId: resolved.bundle.activeRevisionId }
        : {}),
      window: { since, until },
      summary: metrics.summary,
      byTool: metrics.byTool,
      timeSeries: metrics.timeSeries,
      unusedTools: toolNames.filter((name) => !usedTools.has(name)),
      lastUsedByTool,
    };
  }

  async getBundleTelemetry(
    tenantId: string,
    bundleId: string,
    options: {
      revisionId?: string | "all" | undefined;
      toolName?: string | undefined;
      isError?: boolean | undefined;
      since?: number | undefined;
      until?: number | undefined;
      limit?: number | undefined;
      offset?: number | undefined;
      order?: "asc" | "desc" | undefined;
    } = {},
  ): Promise<{
    readonly ok: true;
    readonly tenantId: string;
    readonly bundleId: string;
    readonly revisionId: string | "all";
    readonly events: readonly TelemetryEventResponse[];
    readonly count: number;
  }> {
    const resolved = this.resolveBundleRevision(
      tenantId,
      bundleId,
      options.revisionId,
      { allowAll: true },
    );
    const now = this.#now();
    const until = options.until ?? now;
    const since = options.since ?? until - 3_600_000;
    const events = await this.queryBundleEvents(tenantId, bundleId, {
      revisionId: resolved.revisionId,
      ...(options.toolName !== undefined ? { toolName: options.toolName } : {}),
      ...(options.isError !== undefined ? { isError: options.isError } : {}),
      since,
      until,
      limit: options.limit ?? 100,
      ...(options.offset !== undefined ? { offset: options.offset } : {}),
      order: options.order ?? "desc",
    });
    const formatted = events.map(formatTelemetryEvent);
    return {
      ok: true,
      tenantId,
      bundleId,
      revisionId: resolved.revisionId,
      events: formatted,
      count: formatted.length,
    };
  }

  async getBundleInsights(
    tenantId: string,
    bundleId: string,
    options: {
      revisionId?: string | undefined;
      since?: number | undefined;
      until?: number | undefined;
      windowMs?: number | undefined;
      analyzerOptions?: DiagnosticAnalyzerOptions | undefined;
    } = {},
  ): Promise<DeclarativeAdminBundleInsightsResponse> {
    const resolved = this.resolveBundleRevision(
      tenantId,
      bundleId,
      options.revisionId,
    );
    const revision = resolved.revision!;
    const revisionId = resolved.revisionId as string;
    const now = this.#now();
    const windowMs = Math.max(1_000, options.windowMs ?? 3_600_000);
    const until = options.until ?? now;
    const since = options.since ?? until - windowMs;
    const events = await this.queryBundleEvents(tenantId, bundleId, {
      revisionId,
      since,
      until,
      limit: 10_000,
    });
    const metrics = computeTelemetryMetrics(events, since, until);
    const definition = readBundleDefinition(revision);
    const registry = this.#gateway.getRegistry();
    const entriesByName = new Map(
      (definition?.tools ?? []).map((entry) => [entry.name, entry]),
    );
    const descriptors: ToolDiagnosticDescriptor[] = [];
    for (const tool of revision.tools) {
      const entry = entriesByName.get(tool.name);
      const sourceRevision = entry
        ? registry.getRevision(entry.revisionId)
        : undefined;
      const method = readOperationMethod(
        sourceRevision?.metadata,
        entry?.tool ?? tool.name,
      );
      const methodUpper = method?.toUpperCase() ?? "POST";
      descriptors.push({
        contractName: resolved.bundle.contractName,
        name: tool.name,
        method: methodUpper,
        requestMethod: methodUpper,
        policy: {
          cacheTtlSeconds: tool.cache?.ttlSeconds ?? 0,
          maxOutputTokens: tool.output?.maxTokens,
          outputFields: tool.output?.fields,
          timeoutMs: tool.timeoutMs,
        },
        inputSchema: tool.inputSchema as Record<string, unknown> | undefined,
      });
    }
    const diagnostics = analyzeTelemetryDiagnostics(events, {
      now,
      windowMs: until - since,
      tenantId,
      descriptors,
      ...options.analyzerOptions,
    });
    const usedTools = new Set(metrics.byTool.map((tool) => tool.toolName));
    const toolNames = revision.tools.map((tool) => tool.name);
    const unusedTools = toolNames.filter((name) => !usedTools.has(name));
    const suggestions: DeclarativeAdminBundleSuggestion[] = [];
    for (const name of unusedTools) {
      suggestions.push({
        id: `unused_${name}`,
        kind: "remove_unused_tool",
        severity: "info",
        toolName: name,
        title: `Unused tool '${name}' (0 calls)`,
        message: `Tool '${name}' had no invocations in the selected window. Removing it from the next bundle revision reduces tool-list size and model prompt overhead.`,
        evidence: { requests: 0, windowMs: until - since },
        apply: { action: "remove_tool" },
      });
    }
    for (const hint of diagnostics.hints) {
      if (hint.recommendation.action === "configure_projection") {
        suggestions.push({
          id: hint.id,
          kind: "configure_projection",
          severity: hint.severity,
          toolName: hint.toolName,
          title: hint.title,
          message: hint.message,
          evidence: hint.evidence,
          ...(hint.recommendation.suggestedOutputFields !== undefined
            ? {
                apply: {
                  action: "set_projection" as const,
                  projection: hint.recommendation.suggestedOutputFields,
                },
              }
            : {}),
        });
      } else if (hint.recommendation.action === "configure_cache") {
        suggestions.push({
          id: hint.id,
          kind: "configure_cache",
          severity: hint.severity,
          toolName: hint.toolName,
          title: hint.title,
          message: hint.message,
          evidence: hint.evidence,
          apply: {
            action: "set_cache",
            ttlSeconds: hint.recommendation.suggestedCacheTtlSeconds ?? 120,
          },
        });
      } else if (hint.recommendation.action === "configure_timeout") {
        suggestions.push({
          id: hint.id,
          kind: "configure_timeout",
          severity: hint.severity,
          toolName: hint.toolName,
          title: hint.title,
          message: hint.message,
          evidence: hint.evidence,
          ...(hint.recommendation.suggestedTimeoutMs !== undefined
            ? {
                apply: {
                  action: "set_timeout" as const,
                  timeoutMs: hint.recommendation.suggestedTimeoutMs,
                },
              }
            : {}),
        });
      } else {
        suggestions.push({
          id: hint.id,
          kind: "review_errors",
          severity: hint.severity,
          toolName: hint.toolName,
          title: hint.title,
          message: hint.message,
          evidence: hint.evidence,
        });
      }
    }
    const baseDefinition = toEditableBundleDefinition(definition);
    const candidateDefinition = applyBundleSuggestions(
      baseDefinition,
      suggestions,
    );
    const candidatePreview = this.previewBundle(tenantId, {
      id: bundleId,
      tools: candidateDefinition.tools.map(editableToolToReference),
      maxTools: candidateDefinition.maxTools,
    });
    const diff = computeBundleProposalDiffAndSavings(
      bundleDiffToolsFromRevision(revision),
      (() => {
        const resolvedPreview = resolveBundleSelection(registry, {
          tenantId,
          id: bundleId,
          tools: candidateDefinition.tools.map(editableToolToReference),
          maxTools: candidateDefinition.maxTools,
        });
        return bundleDiffToolsFromResolved(resolvedPreview);
      })(),
      {
        proposalRevisionId: "candidate",
        activeRevisionId: revision.revisionId,
        tenantId,
        bundleId,
        contractName: resolved.bundle.contractName,
      },
    );
    return {
      ok: true,
      tenantId,
      bundleId,
      contractName: resolved.bundle.contractName,
      revisionId,
      window: { since, until },
      toolCount: revision.tools.length,
      metrics: {
        summary: metrics.summary,
        byTool: metrics.byTool,
        timeSeries: metrics.timeSeries,
      },
      unusedTools,
      diagnostics,
      suggestions,
      baseDefinition,
      candidateDefinition,
      candidatePreview,
      diff,
    };
  }

  async getBundleCompare(
    tenantId: string,
    bundleId: string,
    options: {
      fromRevisionId?: string | undefined;
      toRevisionId?: string | undefined;
      since?: number | undefined;
      until?: number | undefined;
      windowMs?: number | undefined;
    } = {},
  ): Promise<DeclarativeAdminBundleCompareResponse> {
    const bundle = this.requireBundle(tenantId, bundleId);
    const toRevisionId =
      options.toRevisionId ??
      bundle.activeRevisionId ??
      bundle.latestRevisionId;
    if (toRevisionId === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Bundle '${bundleId}' has no revisions`,
      );
    }
    const toSummary = bundle.revisions.find(
      (revision) => revision.revisionId === toRevisionId,
    );
    if (toSummary === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Revision '${toRevisionId}' was not found for bundle '${bundleId}'`,
      );
    }
    const ordered = [...bundle.revisions].sort(
      (a, b) => a.createdAt - b.createdAt,
    );
    const toIndex = ordered.findIndex(
      (revision) => revision.revisionId === toRevisionId,
    );
    const fromRevisionId =
      options.fromRevisionId ??
      (toIndex > 0
        ? ordered[toIndex - 1]!.revisionId
        : bundle.activeRevisionId && bundle.activeRevisionId !== toRevisionId
          ? bundle.activeRevisionId
          : ordered[0]!.revisionId);
    if (
      !bundle.revisions.some(
        (revision) => revision.revisionId === fromRevisionId,
      )
    ) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Revision '${fromRevisionId}' was not found for bundle '${bundleId}'`,
      );
    }
    const now = this.#now();
    const until = options.until ?? now;
    const since =
      options.since ?? until - Math.max(1_000, options.windowMs ?? 3_600_000);
    const fromEvents = await this.queryBundleEvents(tenantId, bundleId, {
      revisionId: fromRevisionId,
      since,
      until,
      limit: 10_000,
    });
    const toEvents = await this.queryBundleEvents(tenantId, bundleId, {
      revisionId: toRevisionId,
      since,
      until,
      limit: 10_000,
    });
    const fromMetrics = computeTelemetryMetrics(fromEvents, since, until);
    const toMetrics = computeTelemetryMetrics(toEvents, since, until);
    const fromSummary = bundle.revisions.find(
      (revision) => revision.revisionId === fromRevisionId,
    )!;
    const fromByTool = new Map(
      fromMetrics.byTool.map((tool) => [tool.toolName, tool]),
    );
    const toByTool = new Map(
      toMetrics.byTool.map((tool) => [tool.toolName, tool]),
    );
    const toolNames = [
      ...new Set([...fromByTool.keys(), ...toByTool.keys()]),
    ].sort();
    const byTool: DeclarativeAdminBundleToolComparison[] = toolNames.map(
      (toolName) => {
        const fromTool = fromByTool.get(toolName) ?? null;
        const toTool = toByTool.get(toolName) ?? null;
        return {
          toolName,
          from: fromTool,
          to: toTool,
          delta: {
            requests: (toTool?.requests ?? 0) - (fromTool?.requests ?? 0),
            errors: (toTool?.errors ?? 0) - (fromTool?.errors ?? 0),
            tokens: (toTool?.tokens ?? 0) - (fromTool?.tokens ?? 0),
            avgDurationMs:
              (toTool?.avgDurationMs ?? 0) - (fromTool?.avgDurationMs ?? 0),
          },
        };
      },
    );
    const round = (value: number) => Math.round(value * 1000) / 1000;
    return {
      ok: true,
      tenantId,
      bundleId,
      contractName: bundle.contractName,
      fromRevisionId,
      toRevisionId,
      window: { since, until },
      from: {
        revisionId: fromRevisionId,
        toolCount: fromSummary.toolCount,
        summary: fromMetrics.summary,
      },
      to: {
        revisionId: toRevisionId,
        toolCount: toSummary.toolCount,
        summary: toMetrics.summary,
      },
      delta: {
        requests:
          toMetrics.summary.totalRequests - fromMetrics.summary.totalRequests,
        errors: toMetrics.summary.totalErrors - fromMetrics.summary.totalErrors,
        errorRate: round(
          toMetrics.summary.errorRate - fromMetrics.summary.errorRate,
        ),
        cached: toMetrics.summary.totalCached - fromMetrics.summary.totalCached,
        cacheHitRatio: round(
          toMetrics.summary.cacheHitRatio - fromMetrics.summary.cacheHitRatio,
        ),
        totalTokens:
          toMetrics.summary.totalTokens - fromMetrics.summary.totalTokens,
        avgTokensPerRequest:
          toMetrics.summary.avgTokensPerRequest -
          fromMetrics.summary.avgTokensPerRequest,
        avgDurationMs:
          toMetrics.summary.avgDurationMs - fromMetrics.summary.avgDurationMs,
        p95DurationMs:
          toMetrics.summary.p95DurationMs - fromMetrics.summary.p95DurationMs,
      },
      byTool,
    };
  }

  /** List pending bundle proposals for one bundle or every bundle of a tenant. */
  listBundleProposals(
    tenantId: string,
    bundleId?: string,
  ): DeclarativeAdminBundleProposalSummary[] {
    const registry = this.#gateway.getRegistry();
    const ids =
      bundleId !== undefined ? [bundleId] : this.listBundleIds(tenantId);
    const proposals: DeclarativeAdminBundleProposalSummary[] = [];
    for (const id of ids) {
      const contractName = bundleContractName(id);
      for (const revision of registry.listRevisions(tenantId, contractName)) {
        if (revision.status !== "candidate") continue;
        const proposal = readBundleProposalMetadata(revision);
        if (!proposal) continue;
        proposals.push(
          toBundleProposalSummary(tenantId, id, revision, proposal),
        );
      }
    }
    return proposals;
  }

  /** Submit a bundle revision as a HITL proposal without activating it. */
  async createBundleProposal(options: {
    readonly tenantId: string;
    readonly id: string;
    readonly tools: readonly BundleToolReference[];
    readonly maxTools?: number | undefined;
    readonly proposedBy: string;
    readonly proposalReason?: string | undefined;
    readonly estimatedTokenSavings?: number | undefined;
    readonly tokenId?: string | undefined;
    readonly route?: string | undefined;
  }): Promise<{
    readonly proposal: DeclarativeAdminBundleProposalSummary;
    readonly diff: ProposalDiffReport;
  }> {
    const registry = this.#gateway.getRegistry();
    let resolved: ResolvedBundleSelection;
    try {
      resolved = resolveBundleSelection(registry, {
        tenantId: options.tenantId,
        id: options.id,
        tools: options.tools,
        ...(options.maxTools !== undefined
          ? { maxTools: options.maxTools }
          : {}),
      });
    } catch (error) {
      throw mapGatewayFailure(error);
    }
    const active = registry.getActiveRevision(
      options.tenantId,
      resolved.contractName,
    );
    const previewDiff = computeBundleProposalDiffAndSavings(
      bundleDiffToolsFromRevision(active),
      bundleDiffToolsFromResolved(resolved),
      {
        activeRevisionId: active?.revisionId,
        tenantId: options.tenantId,
        bundleId: options.id,
        contractName: resolved.contractName,
      },
    );
    const estimatedTokenSavings =
      options.estimatedTokenSavings ??
      previewDiff.estimatedTotalTokensSavedPerCall;
    const createdAt = this.#now();
    const proposalMetadata = {
      proposedBy: options.proposedBy,
      createdAt,
      ...(options.proposalReason !== undefined
        ? { proposalReason: options.proposalReason }
        : {}),
      estimatedTokenSavings,
    };

    let revision: ContractRevision;
    try {
      revision = await this.#gateway.publishBundle({
        tenantId: options.tenantId,
        id: options.id,
        tools: options.tools,
        ...(options.maxTools !== undefined
          ? { maxTools: options.maxTools }
          : {}),
        // Match resolveBundleSelection's default budget in the persisted record.
        autoActivate: false,
        metadata: { proposal: proposalMetadata },
      });
    } catch (error) {
      throw mapGatewayFailure(error);
    }
    const stored = readBundleProposalMetadata(revision);
    if (revision.status !== "candidate" || !stored) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_CONFLICT",
        409,
        `Bundle '${options.id}' already has an identical revision in status '${revision.status}'`,
      );
    }
    const diff = this.computeBundleProposalDiffForRevision(
      options.tenantId,
      options.id,
      revision,
    );
    await this.emitAudit({
      type: "admin_bundle_proposal_created",
      timestamp: createdAt,
      route: options.route ?? `bundles/${options.id}/proposals`,
      tokenId: options.tokenId ?? options.proposedBy,
      tenantId: options.tenantId,
      contractName: revision.contractName,
      gatewayRevisionId: revision.revisionId,
      toolCount: revision.tools.length,
      reason: options.proposalReason ?? `proposal_by:${options.proposedBy}`,
    });
    return {
      proposal: toBundleProposalSummary(
        options.tenantId,
        options.id,
        revision,
        stored,
      ),
      diff,
    };
  }

  /** Read one pending bundle proposal and its diff against the active revision. */
  getBundleProposalDiff(
    tenantId: string,
    bundleId: string,
    revisionId: string,
  ): {
    readonly proposal: DeclarativeAdminBundleProposalSummary;
    readonly diff: ProposalDiffReport;
  } {
    const revision = this.requireBundleProposal(tenantId, bundleId, revisionId);
    const proposal = readBundleProposalMetadata(revision)!;
    return {
      proposal: toBundleProposalSummary(tenantId, bundleId, revision, proposal),
      diff: this.computeBundleProposalDiffForRevision(
        tenantId,
        bundleId,
        revision,
      ),
    };
  }

  /** Approve a pending bundle proposal and activate that revision. */
  async approveBundleProposal(options: {
    readonly tenantId: string;
    readonly bundleId: string;
    readonly revisionId: string;
    readonly reviewedBy: string;
    readonly comment?: string | undefined;
    readonly tokenId?: string | undefined;
    readonly route?: string | undefined;
  }): Promise<{
    readonly ok: true;
    readonly revisionId: string;
    readonly status: "active";
    readonly bundle: DeclarativeAdminBundleDetail;
  }> {
    const target = this.requireBundleProposal(
      options.tenantId,
      options.bundleId,
      options.revisionId,
    );
    if (target.status !== "candidate") {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_CONFLICT",
        409,
        `Bundle proposal '${options.revisionId}' is ${target.status}, not pending`,
      );
    }
    const contractName = bundleContractName(options.bundleId);
    let activated: ContractRevision;
    try {
      activated = await this.#gateway.activateRevision(
        options.tenantId,
        contractName,
        options.revisionId,
      );
    } catch (error) {
      throw mapGatewayFailure(error);
    }
    await this.emitAudit({
      type: "admin_bundle_proposal_approved",
      timestamp: this.#now(),
      route:
        options.route ??
        `bundles/${options.bundleId}/proposals/${options.revisionId}/approve`,
      tokenId: options.tokenId ?? options.reviewedBy,
      tenantId: options.tenantId,
      contractName,
      gatewayRevisionId: activated.revisionId,
      toolCount: activated.tools.length,
      reason: options.comment ?? `approved_by:${options.reviewedBy}`,
    });
    return {
      ok: true,
      revisionId: options.revisionId,
      status: "active",
      bundle: this.requireBundle(options.tenantId, options.bundleId),
    };
  }

  /** Reject a pending bundle proposal. Active runtime state is untouched. */
  async rejectBundleProposal(options: {
    readonly tenantId: string;
    readonly bundleId: string;
    readonly revisionId: string;
    readonly reviewedBy: string;
    readonly reason?: string | undefined;
    readonly tokenId?: string | undefined;
    readonly route?: string | undefined;
  }): Promise<{
    readonly ok: true;
    readonly revisionId: string;
    readonly status: "rejected";
    readonly bundle: DeclarativeAdminBundleDetail | undefined;
  }> {
    const target = this.requireBundleProposal(
      options.tenantId,
      options.bundleId,
      options.revisionId,
    );
    if (target.status !== "candidate") {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_CONFLICT",
        409,
        `Bundle proposal '${options.revisionId}' is ${target.status}, not pending`,
      );
    }
    const contractName = bundleContractName(options.bundleId);
    let rejected: ContractRevision;
    try {
      rejected = await this.#gateway.rejectRevision(
        options.tenantId,
        contractName,
        options.revisionId,
      );
    } catch (error) {
      throw mapGatewayFailure(error);
    }
    await this.emitAudit({
      type: "admin_bundle_proposal_rejected",
      timestamp: this.#now(),
      route:
        options.route ??
        `bundles/${options.bundleId}/proposals/${options.revisionId}/reject`,
      tokenId: options.tokenId ?? options.reviewedBy,
      tenantId: options.tenantId,
      contractName,
      gatewayRevisionId: rejected.revisionId,
      toolCount: rejected.tools.length,
      reason: options.reason ?? `rejected_by:${options.reviewedBy}`,
    });
    return {
      ok: true,
      revisionId: options.revisionId,
      status: "rejected",
      bundle: this.describeBundle(options.tenantId, options.bundleId),
    };
  }

  private requireBundleProposal(
    tenantId: string,
    bundleId: string,
    revisionId: string,
  ): ContractRevision {
    const contractName = bundleContractName(bundleId);
    const revision = this.#gateway.getRegistry().getRevision(revisionId);
    if (
      !revision ||
      revision.tenantId !== tenantId ||
      revision.contractName !== contractName ||
      !readBundleProposalMetadata(revision)
    ) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Bundle proposal '${revisionId}' was not found for bundle '${bundleId}'`,
      );
    }
    return revision;
  }

  private computeBundleProposalDiffForRevision(
    tenantId: string,
    bundleId: string,
    revision: ContractRevision,
  ): ProposalDiffReport {
    const registry = this.#gateway.getRegistry();
    const contractName = bundleContractName(bundleId);
    const active = registry.getActiveRevision(tenantId, contractName);
    return computeBundleProposalDiffAndSavings(
      bundleDiffToolsFromRevision(active),
      bundleDiffToolsFromRevision(revision),
      {
        proposalRevisionId: revision.revisionId,
        activeRevisionId: active?.revisionId,
        tenantId,
        bundleId,
        contractName,
      },
    );
  }

  /** HTTP entry point. Never throws; failures become JSON error responses. */
  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    try {
      return await this.dispatch(request, url);
    } catch (error) {
      return await this.errorResponse(error, request, url);
    }
  }

  private async dispatch(request: Request, url: URL): Promise<Response> {
    const segments = splitPath(url.pathname);

    if (segments.length === 0) {
      assertMethod(request, ["GET"]);
      return htmlResponse(ADMIN_INDEX_HTML);
    }

    if (segments[0] === "ui" && segments.length === 2) {
      assertMethod(request, ["GET"]);
      if (segments[1] === "app.js")
        return assetResponse("app.js", ADMIN_APP_JS);
      if (segments[1] === "app.css")
        return assetResponse("app.css", ADMIN_APP_CSS);
      throw routeNotFound(request);
    }

    if (segments[0] === "api" && segments[1] === "v1") {
      return await this.dispatchApi(request, url, segments.slice(2));
    }

    throw routeNotFound(request);
  }

  private async dispatchApi(
    request: Request,
    url: URL,
    segments: readonly string[],
  ): Promise<Response> {
    if (segments.length === 0) {
      assertMethod(request, ["GET"]);
      return jsonResponse(200, {
        service: "chainmcp-declarative-admin",
        apiVersion: 1,
        endpoints: [
          "GET /api/v1/status",
          "GET /api/v1/healthz",
          "GET /api/v1/contracts",
          "GET /api/v1/export/snippets",
          "GET /api/v1/telemetry",
          "GET /api/v1/telemetry/metrics",
          "GET /api/v1/tenants/{tenant}/telemetry",
          "GET /api/v1/tenants/{tenant}/telemetry/metrics",
          "GET /api/v1/tenants/{tenant}/contracts/{contract}/snippets",
          "GET /api/v1/tenants/{tenant}/contracts/{contract}/tools",
          "GET /api/v1/tenants/{tenant}/contracts/{contract}/tools/{toolName}",
          "PATCH /api/v1/tenants/{tenant}/contracts/{contract}/tools/{toolName}",
          "POST /api/v1/tenants/{tenant}/contracts/{contract}/tools/{toolName}/test",
          "POST /api/v1/tenants/{tenant}/contracts/{contract}/curate",
          "GET /api/v1/tenants/{tenant}/contracts/{contract}/revisions",
          "GET /api/v1/tenants/{tenant}/contracts/{contract}/revisions/{revisionId}",
          "POST /api/v1/tenants/{tenant}/contracts/{contract}/validate",
          "POST /api/v1/tenants/{tenant}/contracts/{contract}/preview",
          "POST /api/v1/tenants/{tenant}/contracts/{contract}/publish",
          "POST /api/v1/tenants/{tenant}/contracts/{contract}/rollback",
          "GET /api/v1/tenants/{tenant}/bundles",
          "POST /api/v1/tenants/{tenant}/bundles",
          "GET /api/v1/tenants/{tenant}/bundles/{id}",
          "POST /api/v1/tenants/{tenant}/bundles/preview",
          "POST /api/v1/tenants/{tenant}/bundles/{id}/activate",
          "POST /api/v1/tenants/{tenant}/bundles/{id}/rollback",
          "POST /api/v1/tenants/{tenant}/bundles/{id}/disable",
          "GET /api/v1/tenants/{tenant}/bundles/{id}/snippets",
          "GET /api/v1/tenants/{tenant}/bundles/{id}/proposals",
          "POST /api/v1/tenants/{tenant}/bundles/{id}/proposals",
          "GET /api/v1/tenants/{tenant}/bundles/{id}/proposals/{revision}",
          "POST /api/v1/tenants/{tenant}/bundles/{id}/proposals/{revision}/approve",
          "POST /api/v1/tenants/{tenant}/bundles/{id}/proposals/{revision}/reject",
          "POST /api/v1/tenants/{tenant}/specs",
        ],
      });
    }

    if (segments.length === 1 && segments[0] === "healthz") {
      assertMethod(request, ["GET"]);
      return jsonResponse(200, { status: "ok" });
    }

    if (segments.length === 1 && segments[0] === "status") {
      assertMethod(request, ["GET"]);
      return jsonResponse(200, {
        status: "ok",
        service: "chainmcp-studio",
        apiVersion: 1,
        storeKind: this.#store.kind,
        storage: {
          connected: this.#storageDriver?.isConnected ?? false,
          driver: this.#storageDriver?.id ?? "none",
        },
        contractsCount: this.#bindings.size,
      });
    }

    const principal = await this.authenticate(request, url);
    const route = `${request.method} ${url.pathname}`;

    if (segments.length === 1 && segments[0] === "contracts") {
      assertMethod(request, ["GET"]);
      return jsonResponse(200, {
        contracts: [...this.#bindings.values()]
          .filter(
            (binding) =>
              principal.tenants === "*" ||
              principal.tenants.includes(binding.tenantId),
          )
          .map((binding) => ({
            tenantId: binding.tenantId,
            contractName: binding.contractName,
            baseUrl: binding.destinationPolicy.baseUrl,
            allowedHosts: [...binding.destinationPolicy.allowedHosts],
          })),
      });
    }

    if (segments.length === 1 && segments[0] === "proposals") {
      assertMethod(request, ["GET"]);
      const proposals: DeclarativeAdminStoredRevisionSummary[] = [];
      const contractFilter = url.searchParams.get("contract") ?? undefined;
      const allowedTenants = new Set<string>();
      for (const binding of this.#bindings.values()) {
        if (
          principal.tenants === "*" ||
          principal.tenants.includes(binding.tenantId)
        ) {
          allowedTenants.add(binding.tenantId);
          if (
            contractFilter !== undefined &&
            binding.contractName !== contractFilter
          ) {
            continue;
          }
          const list = await this.readStore(() =>
            this.#store.listProposals(binding.tenantId, binding.contractName),
          );
          proposals.push(...list.map(toStoredRevisionSummary));
        }
      }
      const bundleProposals: DeclarativeAdminBundleProposalSummary[] = [];
      for (const allowedTenant of allowedTenants) {
        bundleProposals.push(
          ...this.listBundleProposals(allowedTenant).filter(
            (proposal) =>
              contractFilter === undefined ||
              proposal.contractName === contractFilter ||
              proposal.bundleId === contractFilter,
          ),
        );
      }
      return jsonResponse(200, {
        proposals,
        count: proposals.length,
        bundleProposals,
        bundleProposalCount: bundleProposals.length,
      });
    }

    if (
      segments.length === 2 &&
      segments[0] === "export" &&
      segments[1] === "snippets"
    ) {
      assertMethod(request, ["GET"]);
      const transportParam = url.searchParams.get("transport");
      const transport =
        transportParam === "sse" || transportParam === "stdio"
          ? transportParam
          : "stdio";
      const serverName =
        url.searchParams.get("name") ?? this.#serverName ?? "chainmcp";
      const sseUrl = url.searchParams.get("sseUrl") ?? undefined;
      const snippets = await generateClientExportSnippets({
        serverName,
        configPath: this.#configPath,
        configObject: this.#configObject,
        transport,
        sseUrl,
      });
      return jsonResponse(200, snippets);
    }

    if (
      segments.length === 2 &&
      segments[0] === "telemetry" &&
      segments[1] === "metrics"
    ) {
      assertMethod(request, ["GET"]);
      const tenantParam = url.searchParams.get("tenant") ?? undefined;
      if (
        tenantParam &&
        principal.tenants !== "*" &&
        !principal.tenants.includes(tenantParam)
      ) {
        throw new DeclarativeAdminError(
          "ADMIN_TENANT_FORBIDDEN",
          403,
          `Token is not authorized for tenant '${tenantParam}'`,
        );
      }
      const toolName = url.searchParams.get("tool") ?? undefined;
      const scope = readTelemetryScopeQuery(url);
      const now = this.#now();
      const until = url.searchParams.has("until")
        ? Number(url.searchParams.get("until"))
        : now;
      const since = url.searchParams.has("since")
        ? Number(url.searchParams.get("since"))
        : until - 3_600_000;

      if (!this.#storageDriver) {
        return jsonResponse(200, computeTelemetryMetrics([], since, until));
      }
      const ringBuffer = this.#storageDriver.getTelemetryRingBuffer();
      const rawEvents = await ringBuffer.query({
        ...(tenantParam ? { tenantId: tenantParam } : {}),
        ...(toolName ? { toolName } : {}),
        ...scope,
        since,
        until,
        limit: 10_000,
      });
      return jsonResponse(
        200,
        computeTelemetryMetrics(rawEvents, since, until),
      );
    }

    if (segments.length === 1 && segments[0] === "telemetry") {
      assertMethod(request, ["GET"]);
      const tenantParam = url.searchParams.get("tenant") ?? undefined;
      if (
        tenantParam &&
        principal.tenants !== "*" &&
        !principal.tenants.includes(tenantParam)
      ) {
        throw new DeclarativeAdminError(
          "ADMIN_TENANT_FORBIDDEN",
          403,
          `Token is not authorized for tenant '${tenantParam}'`,
        );
      }
      const toolName = url.searchParams.get("tool") ?? undefined;
      const scope = readTelemetryScopeQuery(url);
      const statusParam = url.searchParams.get("status") ?? undefined;
      const isError =
        statusParam === "error"
          ? true
          : statusParam === "success"
            ? false
            : undefined;
      const since = url.searchParams.has("since")
        ? Number(url.searchParams.get("since"))
        : undefined;
      const until = url.searchParams.has("until")
        ? Number(url.searchParams.get("until"))
        : undefined;
      const limit = url.searchParams.has("limit")
        ? Math.min(1000, Math.max(1, Number(url.searchParams.get("limit"))))
        : 100;
      const offset = url.searchParams.has("offset")
        ? Math.max(0, Number(url.searchParams.get("offset")))
        : 0;
      const orderParam = url.searchParams.get("order");
      const order = orderParam === "asc" ? "asc" : "desc";

      if (!this.#storageDriver) {
        return jsonResponse(200, { ok: true, events: [], count: 0 });
      }
      const ringBuffer = this.#storageDriver.getTelemetryRingBuffer();
      const rawEvents = await ringBuffer.query({
        ...(tenantParam ? { tenantId: tenantParam } : {}),
        ...(toolName ? { toolName } : {}),
        ...scope,
        ...(isError !== undefined ? { isError } : {}),
        ...(since !== undefined ? { since } : {}),
        ...(until !== undefined ? { until } : {}),
        limit,
        offset,
        order,
      });
      const events = rawEvents.map(formatTelemetryEvent);
      return jsonResponse(200, { ok: true, events, count: events.length });
    }

    if (segments.length === 1 && segments[0] === "diagnostics") {
      assertMethod(request, ["GET"]);
      const tenantParam = url.searchParams.get("tenant") ?? undefined;
      if (
        tenantParam &&
        principal.tenants !== "*" &&
        !principal.tenants.includes(tenantParam)
      ) {
        throw new DeclarativeAdminError(
          "ADMIN_TENANT_FORBIDDEN",
          403,
          `Token is not authorized for tenant '${tenantParam}'`,
        );
      }
      const contractName = url.searchParams.get("contract") ?? undefined;
      const toolName = url.searchParams.get("tool") ?? undefined;
      const windowMs = url.searchParams.has("windowMs")
        ? Number(url.searchParams.get("windowMs"))
        : undefined;
      const tokenBloatThreshold = url.searchParams.has("tokenBloatThreshold")
        ? Number(url.searchParams.get("tokenBloatThreshold"))
        : undefined;

      const report = await this.getDiagnostics({
        tenantId: tenantParam,
        contractName,
        toolName,
        windowMs,
        analyzerOptions: {
          ...(tokenBloatThreshold !== undefined ? { tokenBloatThreshold } : {}),
        },
      });
      return jsonResponse(200, report);
    }

    if (
      segments.length === 3 &&
      segments[0] === "tenants" &&
      segments[2] === "diagnostics"
    ) {
      assertMethod(request, ["GET"]);
      const tenant = segments[1]!;
      assertTenantAllowed(principal, tenant);
      const contractName = url.searchParams.get("contract") ?? undefined;
      const toolName = url.searchParams.get("tool") ?? undefined;
      const windowMs = url.searchParams.has("windowMs")
        ? Number(url.searchParams.get("windowMs"))
        : undefined;
      const tokenBloatThreshold = url.searchParams.has("tokenBloatThreshold")
        ? Number(url.searchParams.get("tokenBloatThreshold"))
        : undefined;

      const report = await this.getDiagnostics({
        tenantId: tenant,
        contractName,
        toolName,
        windowMs,
        analyzerOptions: {
          ...(tokenBloatThreshold !== undefined ? { tokenBloatThreshold } : {}),
        },
      });
      return jsonResponse(200, report);
    }

    if (
      segments.length === 3 &&
      segments[0] === "tenants" &&
      segments[2] === "proposals"
    ) {
      assertMethod(request, ["GET"]);
      const tenant = segments[1]!;
      assertTenantAllowed(principal, tenant);
      const contract = url.searchParams.get("contract") ?? undefined;
      const list = await this.readStore(() =>
        this.#store.listProposals(tenant, contract),
      );
      const bundleProposals = this.listBundleProposals(tenant).filter(
        (proposal) =>
          contract === undefined ||
          proposal.contractName === contract ||
          proposal.bundleId === contract,
      );
      return jsonResponse(200, {
        tenantId: tenant,
        proposals: list.map(toStoredRevisionSummary),
        count: list.length,
        bundleProposals,
        bundleProposalCount: bundleProposals.length,
      });
    }

    if (
      segments.length === 4 &&
      segments[0] === "tenants" &&
      segments[2] === "telemetry" &&
      segments[3] === "metrics"
    ) {
      assertMethod(request, ["GET"]);
      const tenant = segments[1]!;
      assertTenantAllowed(principal, tenant);
      const toolName = url.searchParams.get("tool") ?? undefined;
      const scope = readTelemetryScopeQuery(url);
      const now = this.#now();
      const until = url.searchParams.has("until")
        ? Number(url.searchParams.get("until"))
        : now;
      const since = url.searchParams.has("since")
        ? Number(url.searchParams.get("since"))
        : until - 3_600_000;

      if (!this.#storageDriver) {
        return jsonResponse(200, computeTelemetryMetrics([], since, until));
      }
      const ringBuffer = this.#storageDriver.getTelemetryRingBuffer();
      const rawEvents = await ringBuffer.query({
        tenantId: tenant,
        ...(toolName ? { toolName } : {}),
        ...scope,
        since,
        until,
        limit: 10_000,
      });
      return jsonResponse(
        200,
        computeTelemetryMetrics(rawEvents, since, until),
      );
    }

    if (
      segments.length === 3 &&
      segments[0] === "tenants" &&
      segments[2] === "telemetry"
    ) {
      assertMethod(request, ["GET"]);
      const tenant = segments[1]!;
      assertTenantAllowed(principal, tenant);
      const toolName = url.searchParams.get("tool") ?? undefined;
      const scope = readTelemetryScopeQuery(url);
      const statusParam = url.searchParams.get("status") ?? undefined;
      const isError =
        statusParam === "error"
          ? true
          : statusParam === "success"
            ? false
            : undefined;
      const since = url.searchParams.has("since")
        ? Number(url.searchParams.get("since"))
        : undefined;
      const until = url.searchParams.has("until")
        ? Number(url.searchParams.get("until"))
        : undefined;
      const limit = url.searchParams.has("limit")
        ? Math.min(1000, Math.max(1, Number(url.searchParams.get("limit"))))
        : 100;
      const offset = url.searchParams.has("offset")
        ? Math.max(0, Number(url.searchParams.get("offset")))
        : 0;
      const orderParam = url.searchParams.get("order");
      const order = orderParam === "asc" ? "asc" : "desc";

      if (!this.#storageDriver) {
        return jsonResponse(200, { ok: true, events: [], count: 0 });
      }
      const ringBuffer = this.#storageDriver.getTelemetryRingBuffer();
      const rawEvents = await ringBuffer.query({
        tenantId: tenant,
        ...(toolName ? { toolName } : {}),
        ...scope,
        ...(isError !== undefined ? { isError } : {}),
        ...(since !== undefined ? { since } : {}),
        ...(until !== undefined ? { until } : {}),
        limit,
        offset,
        order,
      });
      const events = rawEvents.map(formatTelemetryEvent);
      return jsonResponse(200, { ok: true, events, count: events.length });
    }

    if (
      segments.length === 3 &&
      segments[0] === "tenants" &&
      segments[2] === "specs"
    ) {
      return await this.handleSpecIntake(
        request,
        segments[1] ?? "",
        principal,
        route,
      );
    }

    if (
      segments.length >= 3 &&
      segments[0] === "tenants" &&
      segments[2] === "sources"
    ) {
      return await this.handleSourceRoutes(
        request,
        url,
        segments.slice(3),
        segments[1] ?? "",
        principal,
        route,
      );
    }

    if (
      segments.length >= 3 &&
      segments[0] === "tenants" &&
      segments[2] === "bundles"
    ) {
      return await this.handleBundleRoutes(
        request,
        url,
        segments.slice(3),
        segments[1] ?? "",
        principal,
        route,
      );
    }

    if (
      segments.length < 4 ||
      segments[0] !== "tenants" ||
      segments[2] !== "contracts"
    ) {
      throw routeNotFound(request);
    }

    const tenantId = segments[1] ?? "";
    const contractName = segments[3] ?? "";
    assertTenantAllowed(principal, tenantId);

    const binding = this.#bindings.get(bindingKey(tenantId, contractName));
    if (binding === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_CONTRACT_UNKNOWN",
        404,
        `No admin binding is configured for tenant '${tenantId}' and contract '${contractName}'`,
      );
    }

    const rest = segments.slice(4);
    if (rest.length === 0) throw routeNotFound(request);

    if (rest.length === 1) {
      switch (rest[0]) {
        case "snippets": {
          assertMethod(request, ["GET"]);
          const transportParam = url.searchParams.get("transport");
          const transport =
            transportParam === "sse" || transportParam === "stdio"
              ? transportParam
              : "stdio";
          const serverName =
            url.searchParams.get("name") ?? binding.contractName;
          const sseUrl = url.searchParams.get("sseUrl") ?? undefined;
          const snippets = await generateClientExportSnippets({
            serverName,
            configPath: this.#configPath,
            configObject: this.#configObject,
            transport,
            sseUrl,
          });
          return jsonResponse(200, snippets);
        }

        case "tools": {
          assertMethod(request, ["GET"]);
          const requestedRevisionId =
            url.searchParams.get("revision") ?? undefined;
          let active =
            requestedRevisionId !== undefined
              ? this.#gateway.getRegistry().getRevision(requestedRevisionId)
              : this.#gateway
                  .getRegistry()
                  .getActiveRevision(tenantId, contractName);
          if (
            requestedRevisionId !== undefined &&
            (!active ||
              active.tenantId !== tenantId ||
              active.contractName !== contractName)
          ) {
            throw new DeclarativeAdminError(
              "ADMIN_REVISION_UNKNOWN",
              404,
              `Revision '${requestedRevisionId}' was not found for contract '${contractName}'`,
            );
          }
          const activeRecord =
            requestedRevisionId !== undefined
              ? undefined
              : await this.#store
                  .getActive(tenantId, contractName)
                  .catch(() => undefined);
          if (requestedRevisionId === undefined && active === undefined) {
            active = latestByCreatedAt(
              this.#gateway.getRegistry().listRevisions(tenantId, contractName),
            );
          }

          let tools: DeclarativeAdminToolSummary[];
          const operationMeta = readToolOperationMeta(active?.metadata);
          if (activeRecord && activeRecord.descriptors.length > 0) {
            tools = activeRecord.descriptors.map((desc) => {
              const meta = operationMeta.get(desc.name);
              return {
                name: desc.name,
                description: desc.description,
                contractRevision: active?.revisionId ?? activeRecord.revisionId,
                requiredScopes: desc.policy?.requiredScopes
                  ? [...desc.policy.requiredScopes]
                  : [],
                inputSchema: desc.inputSchema,
                enabled: desc.enabled !== false,
                method: desc.request.method.toLowerCase() ?? meta?.method,
                path: desc.request.path ?? meta?.path,
              };
            });
          } else {
            tools = (active?.tools ?? []).map((tool) => {
              const meta = operationMeta.get(tool.name);
              return {
                name: tool.name,
                description: tool.description,
                contractRevision: tool.contractRevision ?? "",
                requiredScopes: [...(tool.operation.requiredScopes ?? [])],
                inputSchema: tool.inputSchema,
                enabled: true,
                ...(meta?.method !== undefined ? { method: meta.method } : {}),
                ...(meta?.path !== undefined ? { path: meta.path } : {}),
              };
            });
          }
          return jsonResponse(200, {
            tenantId,
            contractName,
            revisionId: active?.revisionId ?? activeRecord?.revisionId ?? null,
            ...(active
              ? { status: active.status, active: active.status === "active" }
              : {}),
            tools,
          });
        }
        case "curate": {
          assertMethod(request, ["POST"]);
          return await this.handleCurate(request, binding, route, principal);
        }
        case "revisions": {
          assertMethod(request, ["GET"]);
          const revisions = (
            await this.readStore(() =>
              this.#store.listRevisions(tenantId, contractName),
            )
          ).map((record) => toStoredRevisionSummary(record));
          return jsonResponse(200, { tenantId, contractName, revisions });
        }
        case "proposals": {
          if (request.method === "GET") {
            const list = await this.readStore(() =>
              this.#store.listProposals(tenantId, contractName),
            );
            return jsonResponse(200, {
              tenantId,
              contractName,
              proposals: list.map(toStoredRevisionSummary),
              count: list.length,
            });
          }
          assertMethod(request, ["POST"]);
          const body = (await readJsonBody(request, this.#maxRequestBytes)) as {
            descriptors: unknown;
            proposedBy?: string;
            proposalReason?: string;
            estimatedTokenSavings?: number;
          };
          const descriptors = readDescriptors(body);
          const proposedBy =
            typeof body.proposedBy === "string" &&
            body.proposedBy.trim().length > 0
              ? body.proposedBy
              : principal.tokenId;
          const result = await this.createProposal({
            tenantId,
            contractName,
            descriptors,
            proposedBy,
            proposalReason: body.proposalReason,
            estimatedTokenSavings: body.estimatedTokenSavings,
            tokenId: principal.tokenId,
          });
          return jsonResponse(201, result);
        }
        case "validate": {
          assertMethod(request, ["POST"]);
          return await this.handleValidate(request, binding, route, principal);
        }
        case "preview": {
          assertMethod(request, ["POST"]);
          return await this.handlePreview(request, binding, route, principal);
        }
        case "publish": {
          assertMethod(request, ["POST"]);
          return await this.handlePublish(request, binding, route, principal);
        }
        case "rollback": {
          assertMethod(request, ["POST"]);
          return await this.handleRollback(request, binding, route, principal);
        }
        default:
          throw routeNotFound(request);
      }
    }

    if (rest.length === 2 && rest[0] === "tools") {
      if (request.method === "GET") {
        return await this.handleGetTool(binding, rest[1]!);
      }
      assertMethod(request, ["PATCH"]);
      const toolName = rest[1]!;
      return await this.handleCurateTool(
        request,
        binding,
        toolName,
        route,
        principal,
      );
    }

    if (rest.length === 3 && rest[0] === "tools" && rest[2] === "test") {
      assertMethod(request, ["POST"]);
      const toolName = rest[1]!;
      return await this.handleTestTool(
        request,
        binding,
        toolName,
        route,
        principal,
      );
    }

    if (rest.length === 2 && rest[0] === "revisions") {
      assertMethod(request, ["GET"]);
      const revisionId = rest[1] ?? "";
      const record = await this.readStore(() =>
        this.#store.getRevision(tenantId, contractName, revisionId),
      );
      if (record === undefined) {
        throw new DeclarativeAdminError(
          "ADMIN_REVISION_UNKNOWN",
          404,
          `Revision '${revisionId}' was not found for this contract`,
        );
      }
      return jsonResponse(200, {
        ...toStoredRevisionSummary(record),
        descriptorSet: record.descriptors,
      });
    }

    if (rest.length === 2 && rest[0] === "proposals") {
      assertMethod(request, ["GET"]);
      const revisionId = rest[1]!;
      const diffData = await this.getProposalDiff(
        tenantId,
        contractName,
        revisionId,
      );
      return jsonResponse(200, diffData);
    }

    if (rest.length === 3 && rest[0] === "proposals") {
      assertMethod(request, ["POST"]);
      const revisionId = rest[1]!;
      const action = rest[2]!;
      if (action === "approve") {
        const body = (await readJsonBody(request, this.#maxRequestBytes).catch(
          () => ({}),
        )) as {
          comment?: string;
        };
        const approved = await this.approveProposal({
          tenantId,
          contractName,
          revisionId,
          reviewedBy: principal.tokenId,
          comment: body.comment,
          tokenId: principal.tokenId,
        });
        return jsonResponse(200, approved);
      }
      if (action === "reject") {
        const body = (await readJsonBody(request, this.#maxRequestBytes).catch(
          () => ({}),
        )) as {
          reason?: string;
        };
        const rejected = await this.rejectProposal({
          tenantId,
          contractName,
          revisionId,
          reviewedBy: principal.tokenId,
          reason: body.reason,
          tokenId: principal.tokenId,
        });
        return jsonResponse(200, rejected);
      }
      throw routeNotFound(request);
    }

    throw routeNotFound(request);
  }

  private async readStore<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw mapStoreFailure(error);
    }
  }

  private async handleSpecIntake(
    request: Request,
    tenantId: string,
    principal: DeclarativeAdminPrincipal,
    route: string,
  ): Promise<Response> {
    assertTenantAllowed(principal, tenantId);
    assertMethod(request, ["POST"]);

    const input = await readSpecIntakeInput(request, this.#maxRequestBytes);
    let contractName = input.contract;
    if (contractName !== undefined && !CONTRACT_NAME.test(contractName)) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Spec intake requires a valid 'contract' name (1-64 alphanumeric, hyphen, or underscore characters)",
      );
    }

    const existingBinding =
      contractName !== undefined
        ? this.#bindings.get(bindingKey(tenantId, contractName))
        : undefined;
    let destinationPolicy =
      existingBinding?.destinationPolicy ??
      (input.destination !== undefined
        ? buildSpecDestinationPolicy(input.destination)
        : undefined);
    if (destinationPolicy === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Spec intake for a new contract requires 'baseUrl' (or a pre-bound contract binding)",
      );
    }
    const destinationPolicyForFetch = destinationPolicy;

    let content: string;
    let resolvedUrl: string | undefined;
    if (input.kind === "url") {
      try {
        const loaded = await loadSpec({
          source: input.url,
          allowHttp: destinationPolicyForFetch.allowInsecureHttp === true,
          timeoutMs: DEFAULT_SPEC_TIMEOUT_MS,
          maxBytes: DEFAULT_SPEC_MAX_BYTES,
          ...(existingBinding?.resolveHost === undefined
            ? {}
            : { resolver: existingBinding.resolveHost }),
          validateUrl: (url) => {
            assertSpecUrlWithinPolicy(url, destinationPolicyForFetch);
          },
        });
        content = loaded.content;
        resolvedUrl = loaded.resolvedSource;
      } catch (error) {
        throw new DeclarativeAdminError(
          "ADMIN_SPEC_FETCH_FAILED",
          400,
          `Failed to fetch specification: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    } else {
      content = input.content;
    }

    if (content.trim().length === 0) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Specification content must not be empty",
      );
    }

    if (contractName === undefined) {
      contractName = deriveContractNameFromSpec(content);
    }
    const bindingKeyValue = bindingKey(tenantId, contractName);
    const binding =
      this.#bindings.get(bindingKeyValue) ??
      ({
        tenantId,
        contractName,
        destinationPolicy,
      } satisfies DeclarativeAdminContractBinding);
    if (this.#bindings.get(bindingKeyValue) !== undefined) {
      destinationPolicy = binding.destinationPolicy;
    }

    const compiled = compileOpenApi(content, { strict: input.strict });
    if (!compiled.ok || compiled.tools.length === 0) {
      throw new DeclarativeAdminError(
        "ADMIN_SPEC_INVALID",
        422,
        compiled.ok
          ? "OpenAPI specification does not define any usable operations"
          : "OpenAPI specification failed compilation",
        [],
        [],
        { diagnostics: compiled.diagnostics },
      );
    }

    const tools: DeclarativeAdminSpecToolSummary[] = compiled.tools.map(
      (tool) => ({
        name: tool.name,
        description: tool.description,
        method: tool.method,
        path: tool.path,
        readOnly: tool.readOnly,
        deprecated: tool.deprecated,
        requiredScopes: [
          ...new Set(
            tool.security.flatMap((requirement) =>
              Object.values(requirement).flat(),
            ),
          ),
        ],
      }),
    );

    let revision: ContractRevision;
    try {
      revision = await this.#gateway.publishContract({
        tenantId,
        contractName,
        source: content,
        strict: input.strict,
        destinationPolicy,
        ...(binding.limits === undefined ? {} : { limits: binding.limits }),
        ...(binding.credentialProvider === undefined
          ? {}
          : {
              authConfig: {
                credentialProvider: binding.credentialProvider,
              },
            }),
        metadata: {
          source: "spec_intake",
          specKind: input.kind,
          ...(resolvedUrl === undefined ? {} : { specUrl: resolvedUrl }),
          strict: input.strict,
          specSourceHash: compiled.sourceHash,
          specContractRevision: compiled.contractRevision,
          toolSummaries: tools,
          diagnostics: compiled.diagnostics,
        },
        autoActivate: input.activate,
      });
    } catch (error) {
      throw mapGatewayFailure(error);
    }

    this.#bindings.set(bindingKeyValue, binding);

    const storedRevision: StoredSpecSourceRevision = {
      revisionId: revision.revisionId,
      createdAt: revision.createdAt,
      sourceKind: input.kind,
      ...(resolvedUrl === undefined ? {} : { specUrl: resolvedUrl }),
      strict: input.strict,
      sourceHash: compiled.sourceHash,
      contractRevision: compiled.contractRevision,
      toolCount: tools.length,
      tools,
      diagnostics: compiled.diagnostics,
    };
    await this.#sourceStore.upsertRevision({
      tenantId,
      contractName,
      destinationPolicy,
      ...(binding.limits === undefined ? {} : { limits: binding.limits }),
      revision: storedRevision,
      content,
      ...(revision.status === "active"
        ? { activeRevisionId: revision.revisionId }
        : {}),
    });

    const result: DeclarativeAdminSpecIntakeResult = {
      ok: true,
      tenantId,
      contractName,
      revisionId: revision.revisionId,
      gatewayRevisionId: revision.revisionId,
      status: revision.status === "active" ? "active" : "draft",
      source: {
        kind: input.kind,
        ...(resolvedUrl === undefined ? {} : { url: resolvedUrl }),
      },
      sourceHash: revision.sourceHash,
      contractRevision: compiled.contractRevision,
      toolCount: tools.length,
      tools,
      diagnostics: compiled.diagnostics,
      destination: {
        baseUrl: revision.destinationPolicy.baseUrl,
        allowedHosts: [...revision.destinationPolicy.allowedHosts],
      },
    };

    await this.emitAudit({
      type: "admin_spec_intake",
      timestamp: this.#now(),
      route,
      tokenId: principal.tokenId,
      tenantId,
      contractName,
      revisionId: revision.revisionId,
      gatewayRevisionId: revision.revisionId,
      toolCount: tools.length,
      reason: `spec_${input.kind}`,
    });

    return jsonResponse(201, result);
  }

  private async handleSourceRoutes(
    request: Request,
    url: URL,
    rest: readonly string[],
    tenantId: string,
    principal: DeclarativeAdminPrincipal,
    route: string,
  ): Promise<Response> {
    assertTenantAllowed(principal, tenantId);

    if (rest.length === 0) {
      if (request.method === "POST") {
        return await this.handleSpecIntake(request, tenantId, principal, route);
      }
      assertMethod(request, ["GET"]);
      const sources: DeclarativeAdminSourceSummary[] = [];
      for (const summary of await this.listSourceSummaries(tenantId)) {
        sources.push(summary);
      }
      return jsonResponse(200, {
        tenantId,
        sources,
        count: sources.length,
      });
    }

    const contractName = rest[0] ?? "";
    if (!CONTRACT_NAME.test(contractName)) {
      throw new DeclarativeAdminError(
        "ADMIN_CONTRACT_UNKNOWN",
        404,
        `No source contract '${contractName}' exists for tenant '${tenantId}'`,
      );
    }

    if (rest.length === 1) {
      assertMethod(request, ["GET"]);
      const revisionId = url.searchParams.get("revision") ?? undefined;
      const detail = await this.getSourceDetail(
        tenantId,
        contractName,
        revisionId,
      );
      if (!detail) {
        throw new DeclarativeAdminError(
          "ADMIN_CONTRACT_UNKNOWN",
          404,
          `No source contract '${contractName}' exists for tenant '${tenantId}'`,
        );
      }
      return jsonResponse(200, detail);
    }

    if (rest.length === 2 && rest[1] === "revisions") {
      assertMethod(request, ["GET"]);
      const detail = await this.getSourceDetail(tenantId, contractName);
      if (!detail) {
        throw new DeclarativeAdminError(
          "ADMIN_CONTRACT_UNKNOWN",
          404,
          `No source contract '${contractName}' exists for tenant '${tenantId}'`,
        );
      }
      return jsonResponse(200, detail);
    }

    if (
      rest.length === 4 &&
      rest[1] === "revisions" &&
      (rest[3] === "activate" || rest[3] === "rollback")
    ) {
      assertMethod(request, ["POST"]);
      const revisionId = rest[2] ?? "";
      return await this.activateSourceRevisionResponse(
        tenantId,
        contractName,
        revisionId,
        rest[3],
        principal,
        route,
      );
    }

    if (
      rest.length === 2 &&
      (rest[1] === "activate" || rest[1] === "rollback")
    ) {
      assertMethod(request, ["POST"]);
      const revisionId = readGatewayRevisionId(
        await readJsonBody(request, this.#maxRequestBytes),
      );
      return await this.activateSourceRevisionResponse(
        tenantId,
        contractName,
        revisionId,
        rest[1],
        principal,
        route,
      );
    }

    throw routeNotFound(request);
  }

  private async activateSourceRevisionResponse(
    tenantId: string,
    contractName: string,
    revisionId: string,
    action: "activate" | "rollback",
    principal: DeclarativeAdminPrincipal,
    route: string,
  ): Promise<Response> {
    const key = bindingKey(tenantId, contractName);
    let binding = this.#bindings.get(key);
    if (binding === undefined) {
      const record = await this.#sourceStore.getSource(tenantId, contractName);
      if (record !== undefined) {
        binding = sourceRecordToBinding(record);
        this.#bindings.set(key, binding);
      }
    }
    if (binding === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_CONTRACT_UNKNOWN",
        404,
        `No source contract '${contractName}' exists for tenant '${tenantId}'`,
      );
    }
    const registry = this.#gateway.getRegistry();
    const revision = registry.getRevision(revisionId);
    if (
      !revision ||
      revision.tenantId !== tenantId ||
      revision.contractName !== contractName
    ) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Revision '${revisionId}' was not found for contract '${contractName}'`,
      );
    }
    let activated: ContractRevision;
    try {
      activated = await this.#gateway.activateRevision(
        tenantId,
        contractName,
        revisionId,
      );
    } catch (error) {
      throw mapGatewayFailure(error);
    }
    await this.#sourceStore.setActiveRevision(
      tenantId,
      contractName,
      revisionId,
    );
    await this.emitAudit({
      type:
        action === "rollback"
          ? "admin_source_rollback"
          : "admin_source_activate",
      timestamp: this.#now(),
      route,
      tokenId: principal.tokenId,
      tenantId,
      contractName,
      revisionId,
      gatewayRevisionId: activated.revisionId,
      toolCount: activated.tools.length,
    });
    const detail = await this.getSourceDetail(
      tenantId,
      contractName,
      revisionId,
    );
    return jsonResponse(200, detail);
  }

  private async listSourceSummaries(
    tenantId: string,
  ): Promise<DeclarativeAdminSourceSummary[]> {
    const names = new Set<string>();
    for (const binding of this.#bindings.values()) {
      if (binding.tenantId === tenantId) names.add(binding.contractName);
    }
    const records = await this.#sourceStore.listSources();
    for (const record of records) {
      if (record.tenantId === tenantId) names.add(record.contractName);
    }
    for (const contract of this.#gateway.getRegistry().listContracts()) {
      if (
        contract.tenantId === tenantId &&
        !isBundleContractName(contract.contractName)
      ) {
        names.add(contract.contractName);
      }
    }
    const summaries: DeclarativeAdminSourceSummary[] = [];
    for (const name of [...names].sort()) {
      const summary = await this.buildSourceSummary(tenantId, name);
      if (summary) summaries.push(summary);
    }
    return summaries;
  }

  private async buildSourceSummary(
    tenantId: string,
    contractName: string,
  ): Promise<DeclarativeAdminSourceSummary | undefined> {
    const key = bindingKey(tenantId, contractName);
    let binding = this.#bindings.get(key);
    const record = await this.#sourceStore.getSource(tenantId, contractName);
    if (binding === undefined && record !== undefined) {
      binding = sourceRecordToBinding(record);
      this.#bindings.set(key, binding);
    }
    const registry = this.#gateway.getRegistry();
    const gatewayRevisions = registry.listRevisions(tenantId, contractName);
    if (
      binding === undefined &&
      record === undefined &&
      gatewayRevisions.length === 0
    ) {
      return undefined;
    }
    const active = registry.getActiveRevision(tenantId, contractName);
    const storedById = new Map(
      (record?.revisions ?? []).map((revision) => [
        revision.revisionId,
        revision,
      ]),
    );
    const gatewayById = new Map(
      gatewayRevisions.map((revision) => [revision.revisionId, revision]),
    );
    const revisionIds = new Set<string>([
      ...storedById.keys(),
      ...gatewayById.keys(),
    ]);
    const revisions: DeclarativeAdminSourceRevisionSummary[] = [];
    for (const revisionId of revisionIds) {
      const stored = storedById.get(revisionId);
      const gatewayRevision = gatewayById.get(revisionId);
      const metadataTools = gatewayRevision?.metadata?.toolSummaries;
      const metadataToolCount = Array.isArray(metadataTools)
        ? metadataTools.length
        : undefined;
      revisions.push({
        revisionId,
        createdAt:
          stored?.createdAt ?? gatewayRevision?.createdAt ?? this.#now(),
        status: gatewayRevision?.status ?? "candidate",
        active: active?.revisionId === revisionId,
        sourceKind: stored?.sourceKind ?? "content",
        ...(stored?.specUrl !== undefined ? { specUrl: stored.specUrl } : {}),
        strict: stored?.strict ?? true,
        sourceHash: stored?.sourceHash ?? gatewayRevision?.sourceHash ?? "",
        contractRevision: stored?.contractRevision ?? "",
        toolCount:
          stored?.toolCount ??
          gatewayRevision?.tools.length ??
          metadataToolCount ??
          0,
      });
    }
    revisions.sort(
      (a, b) =>
        a.createdAt - b.createdAt || a.revisionId.localeCompare(b.revisionId),
    );
    const latest = latestByCreatedAt(revisions);
    const destinationPolicy =
      binding?.destinationPolicy ?? record?.destinationPolicy;
    if (destinationPolicy === undefined) return undefined;
    const limits = binding?.limits ?? record?.limits;
    return {
      tenantId,
      contractName,
      destination: {
        baseUrl: destinationPolicy.baseUrl,
        allowedHosts: [...destinationPolicy.allowedHosts],
        ...(destinationPolicy.allowInsecureHttp !== undefined
          ? { allowInsecureHttp: destinationPolicy.allowInsecureHttp }
          : {}),
      },
      ...(limits !== undefined ? { limits: { ...limits } } : {}),
      ...(active?.revisionId !== undefined
        ? { activeRevisionId: active.revisionId }
        : record?.activeRevisionId !== undefined
          ? { activeRevisionId: record.activeRevisionId }
          : {}),
      ...(latest !== undefined ? { latestRevisionId: latest.revisionId } : {}),
      updatedAt: record?.updatedAt ?? latest?.createdAt ?? this.#now(),
      persisted: record !== undefined,
      revisions,
    };
  }

  private async getSourceDetail(
    tenantId: string,
    contractName: string,
    revisionId?: string,
  ): Promise<DeclarativeAdminSourceDetail | undefined> {
    const summary = await this.buildSourceSummary(tenantId, contractName);
    if (summary === undefined) return undefined;
    const registry = this.#gateway.getRegistry();
    const selectedRevisionId =
      revisionId ?? summary.activeRevisionId ?? summary.latestRevisionId;
    const selectedRevision =
      selectedRevisionId !== undefined
        ? registry.getRevision(selectedRevisionId)
        : undefined;
    if (
      selectedRevision !== undefined &&
      (selectedRevision.tenantId !== tenantId ||
        selectedRevision.contractName !== contractName)
    ) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Revision '${selectedRevisionId}' was not found for contract '${contractName}'`,
      );
    }
    const operationMeta = readToolOperationMeta(selectedRevision?.metadata);
    const tools: DeclarativeAdminToolSummary[] = (
      selectedRevision?.tools ?? []
    ).map((tool) => {
      const meta = operationMeta.get(tool.name);
      return {
        name: tool.name,
        description: tool.description,
        contractRevision:
          tool.contractRevision ?? selectedRevision?.revisionId ?? "",
        requiredScopes: [...(tool.operation.requiredScopes ?? [])],
        inputSchema: tool.inputSchema,
        enabled: true,
        ...(meta?.method !== undefined ? { method: meta.method } : {}),
        ...(meta?.path !== undefined ? { path: meta.path } : {}),
      };
    });
    return {
      ...summary,
      ...(selectedRevisionId !== undefined ? { selectedRevisionId } : {}),
      tools,
    };
  }

  private async handleBundleRoutes(
    request: Request,
    url: URL,
    rest: readonly string[],
    tenantId: string,
    principal: DeclarativeAdminPrincipal,
    route: string,
  ): Promise<Response> {
    assertTenantAllowed(principal, tenantId);

    if (rest.length === 0) {
      assertMethod(request, ["GET", "POST"]);
      if (request.method === "GET") {
        const bundles = this.listBundles(tenantId);
        return jsonResponse(200, { bundles, count: bundles.length });
      }
      return await this.handleBundlePublish(
        request,
        tenantId,
        principal,
        route,
      );
    }

    if (rest.length === 1 && rest[0] === "preview") {
      assertMethod(request, ["POST"]);
      const input = readBundlePublishInput(
        await readJsonBody(request, this.#maxRequestBytes),
      );
      const preview = this.previewBundle(tenantId, input);
      return jsonResponse(200, preview);
    }

    const bundleId = rest[0] ?? "";
    if (rest.length === 1) {
      assertMethod(request, ["GET"]);
      const bundle = this.describeBundle(tenantId, bundleId);
      if (!bundle) {
        throw new DeclarativeAdminError(
          "ADMIN_BUNDLE_UNKNOWN",
          404,
          `No bundle '${bundleId}' exists for tenant '${tenantId}'`,
        );
      }
      return jsonResponse(200, bundle);
    }

    if (rest.length === 2 && rest[1] === "diff") {
      if (request.method === "GET") {
        const fromRevisionId = url.searchParams.get("from") ?? undefined;
        const toRevisionId = url.searchParams.get("to") ?? undefined;
        return jsonResponse(
          200,
          this.diffBundleRevisions(
            tenantId,
            bundleId,
            fromRevisionId,
            toRevisionId,
          ),
        );
      }
      assertMethod(request, ["POST"]);
      const rawBody = await readJsonBody(request, this.#maxRequestBytes);
      const input = readBundlePublishInput({
        ...(isRecord(rawBody) ? rawBody : {}),
        id: bundleId,
      });
      return jsonResponse(
        200,
        this.previewBundleChange(tenantId, bundleId, input),
      );
    }

    if (rest.length === 2 && rest[1] === "refresh-pins") {
      assertMethod(request, ["POST"]);
      const rawBody = (await readJsonBody(request, this.#maxRequestBytes).catch(
        () => ({}),
      )) as Record<string, unknown>;
      const revisionId =
        typeof rawBody.revisionId === "string" &&
        rawBody.revisionId.trim().length > 0
          ? rawBody.revisionId
          : undefined;
      return jsonResponse(
        200,
        this.refreshBundleSourcePins(tenantId, bundleId, revisionId),
      );
    }

    if (rest.length === 3 && rest[1] === "revisions") {
      assertMethod(request, ["GET"]);
      const revisionId = rest[2] ?? "";
      const bundle = this.requireBundle(tenantId, bundleId);
      const revision = bundle.revisions.find(
        (candidate) => candidate.revisionId === revisionId,
      );
      if (revision === undefined) {
        throw new DeclarativeAdminError(
          "ADMIN_REVISION_UNKNOWN",
          404,
          `Revision '${revisionId}' was not found for bundle '${bundleId}'`,
        );
      }
      return jsonResponse(200, {
        tenantId,
        bundleId,
        contractName: bundle.contractName,
        revision,
      });
    }

    if (rest.length === 2 && rest[1] === "snippets") {
      assertMethod(request, ["GET"]);
      const transportParam = url.searchParams.get("transport");
      const transport =
        transportParam === "sse" ||
        transportParam === "stdio" ||
        transportParam === "http"
          ? transportParam
          : "http";
      const sseUrl = url.searchParams.get("sseUrl") ?? undefined;
      const remoteUrl = url.searchParams.get("remoteUrl") ?? undefined;
      const snippets = await this.getBundleSnippets(tenantId, bundleId, {
        transport,
        sseUrl,
        remoteUrl,
        origin: url.origin,
      });
      return jsonResponse(200, snippets);
    }

    if (rest.length === 2 && rest[1] === "export") {
      assertMethod(request, ["GET"]);
      const revisionParam = url.searchParams.get("revision") ?? undefined;
      const transport =
        url.searchParams.get("transport") === "stdio" ? "stdio" : "http";
      const archive = await this.exportBundle(tenantId, bundleId, {
        ...(revisionParam !== undefined ? { revisionId: revisionParam } : {}),
        transport,
        origin: url.origin,
      });
      await this.emitAudit({
        type: "admin_bundle_export",
        timestamp: this.#now(),
        route,
        tokenId: principal.tokenId,
        tenantId,
        contractName: bundleContractName(bundleId),
        revisionId: archive.revisionId,
        toolCount: archive.toolCount,
        reason: `zip_${transport}`,
      });
      const safeFileName = archive.fileName.replace(/["\\\r\n]/g, "_");
      const headers = new Headers({
        "content-type": archive.contentType ?? "application/zip",
        "content-disposition": `attachment; filename="${safeFileName}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-length": String(archive.bytes.byteLength),
      });
      return new Response(Buffer.from(archive.bytes), {
        status: 200,
        headers,
      });
    }

    if (rest.length === 2 && rest[1] === "connect") {
      assertMethod(request, ["GET"]);
      const transportParam = url.searchParams.get("transport");
      const transport = transportParam === "sse" ? "sse" : "http";
      const sseUrl = url.searchParams.get("sseUrl") ?? undefined;
      const connection = await this.getBundleConnection(tenantId, bundleId, {
        origin: url.origin,
        transport,
        ...(sseUrl !== undefined ? { sseUrl } : {}),
      });
      return jsonResponse(200, connection);
    }

    if (rest.length === 3 && rest[1] === "mcp" && rest[2] === "test") {
      assertMethod(request, ["POST"]);
      return jsonResponse(200, this.testBundleMcp(tenantId, bundleId));
    }

    if (rest.length === 2 && rest[1] === "metrics") {
      assertMethod(request, ["GET"]);
      const revisionParam = url.searchParams.get("revision") ?? undefined;
      const windowMs = url.searchParams.has("windowMs")
        ? Number(url.searchParams.get("windowMs"))
        : undefined;
      const since = url.searchParams.has("since")
        ? Number(url.searchParams.get("since"))
        : undefined;
      const until = url.searchParams.has("until")
        ? Number(url.searchParams.get("until"))
        : undefined;
      const toolName = url.searchParams.get("tool") ?? undefined;
      return jsonResponse(
        200,
        await this.getBundleMetrics(tenantId, bundleId, {
          ...(revisionParam !== undefined ? { revisionId: revisionParam } : {}),
          ...(windowMs !== undefined && Number.isFinite(windowMs)
            ? { windowMs }
            : {}),
          ...(since !== undefined && Number.isFinite(since) ? { since } : {}),
          ...(until !== undefined && Number.isFinite(until) ? { until } : {}),
          ...(toolName !== undefined ? { toolName } : {}),
        }),
      );
    }

    if (rest.length === 2 && rest[1] === "insights") {
      assertMethod(request, ["GET"]);
      const revisionParam = url.searchParams.get("revision") ?? undefined;
      const windowMs = url.searchParams.has("windowMs")
        ? Number(url.searchParams.get("windowMs"))
        : undefined;
      const since = url.searchParams.has("since")
        ? Number(url.searchParams.get("since"))
        : undefined;
      const until = url.searchParams.has("until")
        ? Number(url.searchParams.get("until"))
        : undefined;
      return jsonResponse(
        200,
        await this.getBundleInsights(tenantId, bundleId, {
          ...(revisionParam !== undefined ? { revisionId: revisionParam } : {}),
          ...(windowMs !== undefined && Number.isFinite(windowMs)
            ? { windowMs }
            : {}),
          ...(since !== undefined && Number.isFinite(since) ? { since } : {}),
          ...(until !== undefined && Number.isFinite(until) ? { until } : {}),
        }),
      );
    }

    if (rest.length === 2 && rest[1] === "compare") {
      assertMethod(request, ["GET"]);
      const fromParam = url.searchParams.get("from") ?? undefined;
      const toParam = url.searchParams.get("to") ?? undefined;
      const windowMs = url.searchParams.has("windowMs")
        ? Number(url.searchParams.get("windowMs"))
        : undefined;
      const since = url.searchParams.has("since")
        ? Number(url.searchParams.get("since"))
        : undefined;
      const until = url.searchParams.has("until")
        ? Number(url.searchParams.get("until"))
        : undefined;
      return jsonResponse(
        200,
        await this.getBundleCompare(tenantId, bundleId, {
          ...(fromParam !== undefined ? { fromRevisionId: fromParam } : {}),
          ...(toParam !== undefined ? { toRevisionId: toParam } : {}),
          ...(windowMs !== undefined && Number.isFinite(windowMs)
            ? { windowMs }
            : {}),
          ...(since !== undefined && Number.isFinite(since) ? { since } : {}),
          ...(until !== undefined && Number.isFinite(until) ? { until } : {}),
        }),
      );
    }

    if (rest.length === 2 && rest[1] === "telemetry") {
      assertMethod(request, ["GET"]);
      const revisionParam = url.searchParams.get("revision") ?? undefined;
      const statusParam = url.searchParams.get("status") ?? undefined;
      const isError =
        statusParam === "error"
          ? true
          : statusParam === "success"
            ? false
            : undefined;
      const since = url.searchParams.has("since")
        ? Number(url.searchParams.get("since"))
        : undefined;
      const until = url.searchParams.has("until")
        ? Number(url.searchParams.get("until"))
        : undefined;
      const limit = url.searchParams.has("limit")
        ? Math.min(1000, Math.max(1, Number(url.searchParams.get("limit"))))
        : 100;
      const offset = url.searchParams.has("offset")
        ? Math.max(0, Number(url.searchParams.get("offset")))
        : 0;
      const order = url.searchParams.get("order") === "asc" ? "asc" : "desc";
      const toolName = url.searchParams.get("tool") ?? undefined;
      return jsonResponse(
        200,
        await this.getBundleTelemetry(tenantId, bundleId, {
          ...(revisionParam !== undefined ? { revisionId: revisionParam } : {}),
          ...(toolName !== undefined ? { toolName } : {}),
          ...(isError !== undefined ? { isError } : {}),
          ...(since !== undefined && Number.isFinite(since) ? { since } : {}),
          ...(until !== undefined && Number.isFinite(until) ? { until } : {}),
          limit,
          offset,
          order,
        }),
      );
    }

    if (rest.length === 2 && rest[1] === "proposals") {
      if (request.method === "GET") {
        const proposals = this.listBundleProposals(tenantId, bundleId);
        return jsonResponse(200, {
          tenantId,
          bundleId,
          proposals,
          count: proposals.length,
        });
      }
      assertMethod(request, ["POST"]);
      const rawBody = await readJsonBody(request, this.#maxRequestBytes);
      if (
        typeof rawBody !== "object" ||
        rawBody === null ||
        Array.isArray(rawBody)
      ) {
        throw new DeclarativeAdminError(
          "ADMIN_REQUEST_INVALID",
          400,
          "Request body must be a JSON object",
        );
      }
      const bodyRecord = rawBody as Record<string, unknown>;
      if (
        bodyRecord.id !== undefined &&
        (typeof bodyRecord.id !== "string" || bodyRecord.id !== bundleId)
      ) {
        throw new DeclarativeAdminError(
          "ADMIN_REQUEST_INVALID",
          400,
          "Bundle proposal 'id' must match the bundle route",
        );
      }
      const input = readBundlePublishInput({ ...bodyRecord, id: bundleId });
      const proposedBy =
        typeof bodyRecord.proposedBy === "string" &&
        bodyRecord.proposedBy.trim().length > 0
          ? bodyRecord.proposedBy
          : principal.tokenId;
      if (
        bodyRecord.proposalReason !== undefined &&
        typeof bodyRecord.proposalReason !== "string"
      ) {
        throw new DeclarativeAdminError(
          "ADMIN_REQUEST_INVALID",
          400,
          "'proposalReason' must be a string",
        );
      }
      if (
        bodyRecord.estimatedTokenSavings !== undefined &&
        typeof bodyRecord.estimatedTokenSavings !== "number"
      ) {
        throw new DeclarativeAdminError(
          "ADMIN_REQUEST_INVALID",
          400,
          "'estimatedTokenSavings' must be a number",
        );
      }
      const result = await this.createBundleProposal({
        tenantId,
        id: bundleId,
        tools: input.tools,
        ...(input.maxTools !== undefined ? { maxTools: input.maxTools } : {}),
        proposedBy,
        ...(typeof bodyRecord.proposalReason === "string"
          ? { proposalReason: bodyRecord.proposalReason }
          : {}),
        ...(typeof bodyRecord.estimatedTokenSavings === "number"
          ? { estimatedTokenSavings: bodyRecord.estimatedTokenSavings }
          : {}),
        tokenId: principal.tokenId,
        route,
      });
      return jsonResponse(201, result);
    }

    if (rest.length === 3 && rest[1] === "proposals") {
      assertMethod(request, ["GET"]);
      const revisionId = rest[2] ?? "";
      const result = this.getBundleProposalDiff(tenantId, bundleId, revisionId);
      return jsonResponse(200, result);
    }

    if (
      rest.length === 4 &&
      rest[1] === "proposals" &&
      (rest[3] === "approve" || rest[3] === "reject")
    ) {
      assertMethod(request, ["POST"]);
      const revisionId = rest[2] ?? "";
      const body = (await readJsonBody(request, this.#maxRequestBytes).catch(
        () => ({}),
      )) as { comment?: unknown; reason?: unknown };
      if (rest[3] === "approve") {
        const approved = await this.approveBundleProposal({
          tenantId,
          bundleId,
          revisionId,
          reviewedBy: principal.tokenId,
          ...(typeof body.comment === "string"
            ? { comment: body.comment }
            : {}),
          tokenId: principal.tokenId,
          route,
        });
        return jsonResponse(200, approved);
      }
      const rejected = await this.rejectBundleProposal({
        tenantId,
        bundleId,
        revisionId,
        reviewedBy: principal.tokenId,
        ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
        tokenId: principal.tokenId,
        route,
      });
      return jsonResponse(200, rejected);
    }

    if (
      rest.length === 2 &&
      (rest[1] === "activate" || rest[1] === "rollback")
    ) {
      assertMethod(request, ["POST"]);
      this.requireBundle(tenantId, bundleId);
      const revisionId = readGatewayRevisionId(
        await readJsonBody(request, this.#maxRequestBytes),
      );
      const contractName = bundleContractName(bundleId);
      let revision: ContractRevision;
      try {
        revision =
          rest[1] === "activate"
            ? await this.#gateway.activateRevision(
                tenantId,
                contractName,
                revisionId,
              )
            : await this.#gateway.rollbackContract(
                tenantId,
                contractName,
                revisionId,
              );
      } catch (error) {
        throw mapGatewayFailure(error);
      }
      const bundle = this.requireBundle(tenantId, bundleId);
      await this.emitAudit({
        type:
          rest[1] === "activate"
            ? "admin_bundle_activate"
            : "admin_bundle_rollback",
        timestamp: this.#now(),
        route,
        tokenId: principal.tokenId,
        tenantId,
        contractName,
        gatewayRevisionId: revision.revisionId,
        toolCount: revision.tools.length,
      });
      return jsonResponse(200, bundle);
    }

    if (rest.length === 2 && rest[1] === "disable") {
      assertMethod(request, ["POST"]);
      this.requireBundle(tenantId, bundleId);
      const contractName = bundleContractName(bundleId);
      let revision: ContractRevision;
      try {
        revision = await this.#gateway.disableContract(tenantId, contractName);
      } catch (error) {
        throw mapGatewayFailure(error);
      }
      const bundle = this.requireBundle(tenantId, bundleId);
      await this.emitAudit({
        type: "admin_bundle_disable",
        timestamp: this.#now(),
        route,
        tokenId: principal.tokenId,
        tenantId,
        contractName,
        gatewayRevisionId: revision.revisionId,
        toolCount: revision.tools.length,
      });
      return jsonResponse(200, bundle);
    }

    throw routeNotFound(request);
  }

  private async handleBundlePublish(
    request: Request,
    tenantId: string,
    principal: DeclarativeAdminPrincipal,
    route: string,
  ): Promise<Response> {
    const input = readBundlePublishInput(
      await readJsonBody(request, this.#maxRequestBytes),
    );
    const bundle = await this.publishBundle(tenantId, input, {
      tokenId: principal.tokenId,
      route,
    });
    return jsonResponse(201, bundle);
  }

  private requireBundle(
    tenantId: string,
    bundleId: string,
  ): DeclarativeAdminBundleDetail {
    const bundle = this.describeBundle(tenantId, bundleId);
    if (!bundle) {
      throw new DeclarativeAdminError(
        "ADMIN_BUNDLE_UNKNOWN",
        404,
        `No bundle '${bundleId}' exists for tenant '${tenantId}'`,
      );
    }
    return bundle;
  }

  private listBundleIds(tenantId: string): readonly string[] {
    const ids = new Set<string>();
    for (const contract of this.#gateway.getRegistry().listContracts()) {
      if (
        contract.tenantId === tenantId &&
        isBundleContractName(contract.contractName)
      ) {
        ids.add(contract.contractName.slice(BUNDLE_CONTRACT_PREFIX.length));
      }
    }
    return [...ids].sort();
  }

  private describeBundle(
    tenantId: string,
    bundleId: string,
  ): DeclarativeAdminBundleDetail | undefined {
    const registry = this.#gateway.getRegistry();
    const contractName = bundleContractName(bundleId);
    const revisions = registry.listRevisions(tenantId, contractName);
    if (revisions.length === 0) return undefined;
    const active = registry.getActiveRevision(tenantId, contractName);
    const latest = latestByCreatedAt(revisions) ?? revisions[0]!;
    const representative = active ?? latest;
    const definition =
      readBundleDefinition(representative) ?? readBundleDefinition(latest);
    const sourcePinCache = new Map<
      string,
      { activeRevisionId?: string; latestRevisionId?: string }
    >();
    const readSourcePinState = (contract: string) => {
      const cached = sourcePinCache.get(contract);
      if (cached) return cached;
      const sourceRevisions = registry.listRevisions(tenantId, contract);
      const activeSource = registry.getActiveRevision(tenantId, contract);
      const latestSource = latestByCreatedAt(sourceRevisions);
      const state = {
        ...(activeSource ? { activeRevisionId: activeSource.revisionId } : {}),
        ...(latestSource ? { latestRevisionId: latestSource.revisionId } : {}),
      };
      sourcePinCache.set(contract, state);
      return state;
    };
    const tools = (definition?.tools ?? []).map((entry) => {
      const sourceRevision = registry.getRevision(entry.revisionId);
      const sourceTool = sourceRevision?.tools.find(
        (candidate) => candidate.name === entry.tool,
      );
      const pinState = readSourcePinState(entry.contract);
      let baseName = entry.name;
      if (
        entry.prefix !== undefined &&
        baseName.startsWith(`${entry.prefix}__`)
      ) {
        baseName = baseName.slice(entry.prefix.length + 2);
      }
      const nameOverride = baseName !== entry.tool ? baseName : undefined;
      const sourceOutdated =
        pinState.activeRevisionId !== undefined
          ? pinState.activeRevisionId !== entry.revisionId
          : pinState.latestRevisionId !== undefined
            ? pinState.latestRevisionId !== entry.revisionId
            : false;
      const projection = entry.projection ?? sourceTool?.output?.fields;
      const cache = entry.cache ?? sourceTool?.cache;
      return {
        name: entry.name,
        description: entry.description ?? sourceTool?.description ?? "",
        sourceContract: entry.contract,
        sourceTool: entry.tool,
        sourceRevisionId: entry.revisionId,
        requiredScopes: [...(sourceTool?.operation.requiredScopes ?? [])],
        ...(entry.prefix !== undefined ? { prefix: entry.prefix } : {}),
        ...(nameOverride !== undefined ? { nameOverride } : {}),
        ...(entry.description !== undefined
          ? { descriptionOverride: entry.description }
          : {}),
        ...(sourceTool?.description !== undefined
          ? { sourceDescription: sourceTool.description }
          : {}),
        ...(projection !== undefined ? { projection } : {}),
        ...(cache !== undefined ? { cache } : {}),
        ...(pinState.activeRevisionId !== undefined
          ? { activeSourceRevisionId: pinState.activeRevisionId }
          : {}),
        ...(pinState.latestRevisionId !== undefined
          ? { latestSourceRevisionId: pinState.latestRevisionId }
          : {}),
        ...(sourceOutdated ? { sourceOutdated: true } : {}),
      };
    });
    const editableDefinition = toEditableBundleDefinition(definition);
    const status: DeclarativeAdminBundleStatus = active
      ? "active"
      : revisions.some((revision) => revision.status === "disabled")
        ? "disabled"
        : "draft";
    const revisionSummaries: DeclarativeAdminBundleRevisionSummary[] =
      revisions.map((revision) => {
        const revisionDefinition = readBundleDefinition(revision);
        const proposal = readBundleProposalMetadata(revision);
        return {
          revisionId: revision.revisionId,
          createdAt: revision.createdAt,
          status: revision.status,
          toolCount: revision.tools.length,
          toolNames: revision.tools.map((tool) => tool.name),
          sourceRevisionIds: [
            ...new Set(
              (revisionDefinition?.tools ?? []).map(
                (entry) => entry.revisionId,
              ),
            ),
          ],
          maxTools: revisionDefinition?.maxTools ?? DEFAULT_BUNDLE_MAX_TOOLS,
          definition: toEditableBundleDefinition(revisionDefinition),
          destination: {
            baseUrl: revision.destinationPolicy.baseUrl,
            allowedHosts: [...revision.destinationPolicy.allowedHosts],
          },
          requiredScopes: [...(revision.authConfig?.requiredScopes ?? [])],
          ...(proposal?.proposedBy !== undefined
            ? { proposedBy: proposal.proposedBy }
            : {}),
          ...(proposal?.proposalReason !== undefined
            ? { proposalReason: proposal.proposalReason }
            : {}),
          ...(proposal?.estimatedTokenSavings !== undefined
            ? { estimatedTokenSavings: proposal.estimatedTokenSavings }
            : {}),
        };
      });
    const pendingProposals = revisions
      .filter(
        (revision) =>
          revision.status === "candidate" &&
          readBundleProposalMetadata(revision) !== undefined,
      )
      .map((revision) => {
        const proposal = readBundleProposalMetadata(revision)!;
        const revisionDefinition = readBundleDefinition(revision);
        return {
          revisionId: revision.revisionId,
          createdAt: proposal.createdAt,
          status: revision.status,
          toolCount: revision.tools.length,
          toolNames: revision.tools.map((tool) => tool.name),
          sourceRevisionIds: [
            ...new Set(
              (revisionDefinition?.tools ?? []).map(
                (entry) => entry.revisionId,
              ),
            ),
          ],
          maxTools: revisionDefinition?.maxTools ?? DEFAULT_BUNDLE_MAX_TOOLS,
          definition: toEditableBundleDefinition(revisionDefinition),
          destination: {
            baseUrl: revision.destinationPolicy.baseUrl,
            allowedHosts: [...revision.destinationPolicy.allowedHosts],
          },
          requiredScopes: [...(revision.authConfig?.requiredScopes ?? [])],
          proposedBy: proposal.proposedBy,
          ...(proposal.proposalReason !== undefined
            ? { proposalReason: proposal.proposalReason }
            : {}),
          ...(proposal.estimatedTokenSavings !== undefined
            ? { estimatedTokenSavings: proposal.estimatedTokenSavings }
            : {}),
        };
      });
    const statusWithProposal: DeclarativeAdminBundleStatus =
      pendingProposals.length > 0 && !active
        ? "proposal"
        : latest.status === "rejected" && !active
          ? "rejected"
          : status;
    return {
      id: bundleId,
      tenantId,
      contractName,
      status: statusWithProposal,
      ...(active ? { activeRevisionId: active.revisionId } : {}),
      latestRevisionId: latest.revisionId,
      maxTools: editableDefinition.maxTools,
      definition: editableDefinition,
      toolCount: tools.length,
      tools,
      destination: {
        baseUrl: representative.destinationPolicy.baseUrl,
        allowedHosts: [...representative.destinationPolicy.allowedHosts],
      },
      requiredScopes: [...(representative.authConfig?.requiredScopes ?? [])],
      revisions: revisionSummaries,
      proposals: pendingProposals,
    };
  }

  private diffBundleRevisions(
    tenantId: string,
    bundleId: string,
    fromRevisionId?: string,
    toRevisionId?: string,
  ): {
    readonly tenantId: string;
    readonly bundleId: string;
    readonly contractName: string;
    readonly from: {
      readonly revisionId: string;
      readonly status: ContractRevisionStatus;
      readonly createdAt: number;
      readonly toolCount: number;
      readonly definition: DeclarativeAdminBundleDefinition;
    } | null;
    readonly to: {
      readonly revisionId: string;
      readonly status: ContractRevisionStatus;
      readonly createdAt: number;
      readonly toolCount: number;
      readonly definition: DeclarativeAdminBundleDefinition;
    };
    readonly diff: ProposalDiffReport;
  } {
    const registry = this.#gateway.getRegistry();
    const contractName = bundleContractName(bundleId);
    const revisions = registry.listRevisions(tenantId, contractName);
    if (revisions.length === 0) {
      throw new DeclarativeAdminError(
        "ADMIN_BUNDLE_UNKNOWN",
        404,
        `No bundle '${bundleId}' exists for tenant '${tenantId}'`,
      );
    }
    const active = registry.getActiveRevision(tenantId, contractName);
    const from =
      fromRevisionId !== undefined
        ? registry.getRevision(fromRevisionId)
        : active;
    if (
      fromRevisionId !== undefined &&
      (!from ||
        from.tenantId !== tenantId ||
        from.contractName !== contractName)
    ) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Revision '${fromRevisionId}' was not found for bundle '${bundleId}'`,
      );
    }
    const to =
      toRevisionId !== undefined
        ? registry.getRevision(toRevisionId)
        : latestByCreatedAt(revisions);
    if (
      !to ||
      (toRevisionId !== undefined &&
        (to.tenantId !== tenantId || to.contractName !== contractName))
    ) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Revision '${toRevisionId ?? ""}' was not found for bundle '${bundleId}'`,
      );
    }
    const diff = computeBundleProposalDiffAndSavings(
      bundleDiffToolsFromRevision(from),
      bundleDiffToolsFromRevision(to),
      {
        proposalRevisionId: to.revisionId,
        activeRevisionId: from?.revisionId,
        tenantId,
        bundleId,
        contractName,
      },
    );
    const summarize = (revision: ContractRevision) => ({
      revisionId: revision.revisionId,
      status: revision.status,
      createdAt: revision.createdAt,
      toolCount: revision.tools.length,
      definition: toEditableBundleDefinition(readBundleDefinition(revision)),
    });
    return {
      tenantId,
      bundleId,
      contractName,
      from: from ? summarize(from) : null,
      to: summarize(to),
      diff,
    };
  }

  private previewBundleChange(
    tenantId: string,
    bundleId: string,
    input: {
      readonly id: string;
      readonly tools: readonly BundleToolReference[];
      readonly maxTools?: number | undefined;
    },
  ): {
    readonly tenantId: string;
    readonly bundleId: string;
    readonly contractName: string;
    readonly baseRevisionId: string | null;
    readonly diff: ProposalDiffReport;
  } {
    const bundle = this.requireBundle(tenantId, bundleId);
    const registry = this.#gateway.getRegistry();
    const contractName = bundleContractName(bundleId);
    let resolved: ResolvedBundleSelection;
    try {
      resolved = resolveBundleSelection(registry, {
        tenantId,
        id: bundleId,
        tools: input.tools,
        ...(input.maxTools !== undefined ? { maxTools: input.maxTools } : {}),
      });
    } catch (error) {
      throw mapGatewayFailure(error);
    }
    const baseRevisionId = bundle.activeRevisionId ?? bundle.latestRevisionId;
    const base = registry.getRevision(baseRevisionId);
    const diff = computeBundleProposalDiffAndSavings(
      bundleDiffToolsFromRevision(base),
      bundleDiffToolsFromResolved(resolved),
      {
        proposalRevisionId: "pending",
        activeRevisionId: base?.revisionId,
        tenantId,
        bundleId,
        contractName,
      },
    );
    return {
      tenantId,
      bundleId,
      contractName,
      baseRevisionId: base?.revisionId ?? null,
      diff,
    };
  }

  private refreshBundleSourcePins(
    tenantId: string,
    bundleId: string,
    revisionId?: string,
  ): {
    readonly ok: true;
    readonly tenantId: string;
    readonly bundleId: string;
    readonly baseRevisionId: string;
    readonly definition: DeclarativeAdminBundleDefinition;
    readonly changedPins: ReadonlyArray<{
      readonly contract: string;
      readonly tool: string;
      readonly fromRevisionId: string | undefined;
      readonly toRevisionId: string;
    }>;
    readonly preview: DeclarativeAdminBundlePreview;
    readonly diff: ProposalDiffReport;
  } {
    const bundle = this.requireBundle(tenantId, bundleId);
    const registry = this.#gateway.getRegistry();
    const contractName = bundleContractName(bundleId);
    const baseRevisionId =
      revisionId ?? bundle.activeRevisionId ?? bundle.latestRevisionId;
    const base = registry.getRevision(baseRevisionId);
    if (
      !base ||
      base.tenantId !== tenantId ||
      base.contractName !== contractName
    ) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Revision '${baseRevisionId}' was not found for bundle '${bundleId}'`,
      );
    }
    const definition = readBundleDefinition(base);
    if (!definition) {
      throw new DeclarativeAdminError(
        "ADMIN_PUBLISH_FAILED",
        409,
        `Bundle '${bundleId}' revision '${baseRevisionId}' has no persisted definition`,
      );
    }
    const references = bundleDefinitionToolReferences(definition);
    const changedPins: Array<{
      contract: string;
      tool: string;
      fromRevisionId: string | undefined;
      toRevisionId: string;
    }> = [];
    const updatedReferences: BundleToolReference[] = [];
    for (const reference of references) {
      const sourceRevisions = registry.listRevisions(
        tenantId,
        reference.contract,
      );
      const sourceRevision =
        registry.getActiveRevision(tenantId, reference.contract) ??
        latestByCreatedAt(sourceRevisions);
      if (!sourceRevision) {
        throw mapGatewayFailure(
          new GatewayError(
            "BUNDLE_SOURCE_MISSING",
            `Bundle source for contract '${reference.contract}' was not found for tenant '${tenantId}'`,
          ),
        );
      }
      if (!sourceRevision.tools.some((tool) => tool.name === reference.tool)) {
        throw mapGatewayFailure(
          new GatewayError(
            "BUNDLE_SOURCE_MISSING",
            `Tool '${reference.tool}' was not found in contract '${reference.contract}' revision '${sourceRevision.revisionId}'`,
          ),
        );
      }
      if (reference.revisionId !== sourceRevision.revisionId) {
        changedPins.push({
          contract: reference.contract,
          tool: reference.tool,
          fromRevisionId: reference.revisionId,
          toRevisionId: sourceRevision.revisionId,
        });
      }
      updatedReferences.push({
        ...reference,
        revisionId: sourceRevision.revisionId,
      });
    }
    let resolved: ResolvedBundleSelection;
    try {
      resolved = resolveBundleSelection(registry, {
        tenantId,
        id: bundleId,
        tools: updatedReferences,
        maxTools: definition.maxTools,
      });
    } catch (error) {
      throw mapGatewayFailure(error);
    }
    const preview = this.previewBundle(tenantId, {
      id: bundleId,
      tools: updatedReferences,
      maxTools: definition.maxTools,
    });
    const diff = computeBundleProposalDiffAndSavings(
      bundleDiffToolsFromRevision(base),
      bundleDiffToolsFromResolved(resolved),
      {
        proposalRevisionId: "pending",
        activeRevisionId: base.revisionId,
        tenantId,
        bundleId,
        contractName,
      },
    );
    return {
      ok: true,
      tenantId,
      bundleId,
      baseRevisionId,
      definition: toEditableBundleDefinitionFromReferences(
        updatedReferences,
        definition.maxTools,
      ),
      changedPins,
      preview,
      diff,
    };
  }

  private async handleValidate(
    request: Request,
    binding: DeclarativeAdminContractBinding,
    route: string,
    principal: DeclarativeAdminPrincipal,
  ): Promise<Response> {
    const descriptors = readDescriptors(
      await readJsonBody(request, this.#maxRequestBytes),
    );
    const { evaluation } = evaluateDescriptorSet({
      descriptors,
      authSchemes: binding.authSchemes,
    });

    await this.emitAudit({
      type: "admin_validate",
      timestamp: this.#now(),
      route,
      tokenId: principal.tokenId,
      tenantId: binding.tenantId,
      contractName: binding.contractName,
      toolCount: evaluation.tools.length,
      reason: evaluation.valid ? undefined : "descriptors_invalid",
    });

    return jsonResponse(evaluation.valid ? 200 : 422, evaluation);
  }

  private async handlePreview(
    request: Request,
    binding: DeclarativeAdminContractBinding,
    route: string,
    principal: DeclarativeAdminPrincipal,
  ): Promise<Response> {
    const descriptors = readDescriptors(
      await readJsonBody(request, this.#maxRequestBytes),
    );
    const { preview } = evaluateDescriptorSet({
      descriptors,
      authSchemes: binding.authSchemes,
    });

    await this.emitAudit({
      type: "admin_preview",
      timestamp: this.#now(),
      route,
      tokenId: principal.tokenId,
      tenantId: binding.tenantId,
      contractName: binding.contractName,
      toolCount: preview.tools.length,
      reason: preview.valid ? undefined : "descriptors_invalid",
    });

    return jsonResponse(preview.valid ? 200 : 422, preview);
  }

  private async handlePublish(
    request: Request,
    binding: DeclarativeAdminContractBinding,
    route: string,
    principal: DeclarativeAdminPrincipal,
  ): Promise<Response> {
    const descriptors = readDescriptors(
      await readJsonBody(request, this.#maxRequestBytes),
    );
    const { evaluation, parsed } = evaluateDescriptorSet({
      descriptors,
      authSchemes: binding.authSchemes,
    });

    if (!evaluation.valid) {
      return jsonResponse(422, evaluation);
    }

    const published = await this.publishParsedDescriptors(
      binding,
      parsed,
      principal.tokenId,
    );

    await this.emitAudit({
      type: "admin_publish",
      timestamp: this.#now(),
      route,
      tokenId: principal.tokenId,
      tenantId: binding.tenantId,
      contractName: binding.contractName,
      revisionId: published.revisionId,
      ...(published.gatewayRevisionId === undefined
        ? {}
        : { gatewayRevisionId: published.gatewayRevisionId }),
      toolCount: published.toolCount,
    });

    return jsonResponse(201, published);
  }

  private async handleRollback(
    request: Request,
    binding: DeclarativeAdminContractBinding,
    route: string,
    principal: DeclarativeAdminPrincipal,
  ): Promise<Response> {
    const revisionId = readRevisionId(
      await readJsonBody(request, this.#maxRequestBytes),
    );
    const target = await this.readStore(() =>
      this.#store.getRevision(
        binding.tenantId,
        binding.contractName,
        revisionId,
      ),
    );
    if (target === undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_UNKNOWN",
        404,
        `Revision '${revisionId}' was not found for this contract`,
      );
    }
    if (target.status === "active") {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_CONFLICT",
        409,
        `Revision '${revisionId}' is already active`,
      );
    }
    if (target.status !== "superseded") {
      throw new DeclarativeAdminError(
        "ADMIN_REVISION_CONFLICT",
        409,
        `Revision '${revisionId}' is ${target.status} and cannot be restored`,
      );
    }

    const { evaluation, parsed } = evaluateDescriptorSet({
      descriptors: target.descriptors,
      authSchemes: binding.authSchemes,
    });
    if (!evaluation.valid) {
      throw new DeclarativeAdminError(
        "ADMIN_DESCRIPTOR_INVALID",
        422,
        `Stored revision '${revisionId}' no longer validates under the current contract binding (${evaluation.diagnostics
          .map((diagnostic) => diagnostic.code)
          .join(", ")})`,
        evaluation.diagnostics.flatMap((diagnostic) => diagnostic.issues),
      );
    }

    const published = await this.publishParsedDescriptors(
      binding,
      parsed,
      principal.tokenId,
      revisionId,
    );

    await this.emitAudit({
      type: "admin_rollback",
      timestamp: this.#now(),
      route,
      tokenId: principal.tokenId,
      tenantId: binding.tenantId,
      contractName: binding.contractName,
      revisionId: published.revisionId,
      ...(published.gatewayRevisionId === undefined
        ? {}
        : { gatewayRevisionId: published.gatewayRevisionId }),
      toolCount: published.toolCount,
      reason: `rollback_of:${revisionId}`,
    });

    return jsonResponse(201, published);
  }

  private async handleGetTool(
    binding: DeclarativeAdminContractBinding,
    toolName: string,
  ): Promise<Response> {
    const activeRecord = await this.readStore(() =>
      this.#store.getActive(binding.tenantId, binding.contractName),
    ).catch(() => undefined);
    const activeGateway = this.#gateway
      .getRegistry()
      .getActiveRevision(binding.tenantId, binding.contractName);

    if (activeRecord && activeRecord.descriptors.length > 0) {
      const desc = activeRecord.descriptors.find((d) => d.name === toolName);
      if (!desc) {
        throw new DeclarativeAdminError(
          "ADMIN_TOOL_NOT_FOUND",
          404,
          `Tool '${toolName}' was not found in contract '${binding.contractName}'`,
        );
      }
      return jsonResponse(200, {
        tenantId: binding.tenantId,
        contractName: binding.contractName,
        tool: {
          name: desc.name,
          description: desc.description,
          contractRevision:
            activeGateway?.revisionId ?? activeRecord.revisionId,
          requiredScopes: desc.policy?.requiredScopes
            ? [...desc.policy.requiredScopes]
            : [],
          inputSchema: desc.inputSchema,
          enabled: desc.enabled !== false,
        },
      });
    }

    const tool = activeGateway?.tools.find((t) => t.name === toolName);
    if (!tool) {
      throw new DeclarativeAdminError(
        "ADMIN_TOOL_NOT_FOUND",
        404,
        `Tool '${toolName}' was not found in contract '${binding.contractName}'`,
      );
    }

    return jsonResponse(200, {
      tenantId: binding.tenantId,
      contractName: binding.contractName,
      tool: {
        name: tool.name,
        description: tool.description,
        contractRevision: tool.contractRevision ?? "",
        requiredScopes: [...(tool.operation.requiredScopes ?? [])],
        inputSchema: tool.inputSchema,
        enabled: true,
      },
    });
  }

  private async handleCurateTool(
    request: Request,
    binding: DeclarativeAdminContractBinding,
    toolName: string,
    route: string,
    principal: DeclarativeAdminPrincipal,
  ): Promise<Response> {
    const body = await readJsonBody(request, this.#maxRequestBytes);
    if (
      typeof body !== "object" ||
      body === null ||
      typeof (body as { enabled?: unknown }).enabled !== "boolean"
    ) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Curate request body must be a JSON object with a boolean 'enabled' property",
      );
    }
    const targetEnabled = (body as { enabled: boolean }).enabled;

    return await this.executeCurate(
      binding,
      [{ toolName, enabled: targetEnabled }],
      route,
      principal,
    );
  }

  private async handleTestTool(
    request: Request,
    binding: DeclarativeAdminContractBinding,
    toolName: string,
    route: string,
    principal: DeclarativeAdminPrincipal,
  ): Promise<Response> {
    const body = await readJsonBody(request, this.#maxRequestBytes);
    if (body !== null && typeof body !== "object") {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Test request body must be a JSON object",
      );
    }
    const dict = (body as Record<string, unknown>) ?? {};

    const activeRecord = await this.readStore(() =>
      this.#store.getActive(binding.tenantId, binding.contractName),
    ).catch(() => undefined);

    let desc: DeclarativeToolDescriptor | undefined;
    if (activeRecord && activeRecord.descriptors.length > 0) {
      desc = activeRecord.descriptors.find((d) => d.name === toolName);
    }

    if (!desc) {
      const activeGateway = this.#gateway
        .getRegistry()
        .getActiveRevision(binding.tenantId, binding.contractName);
      if (
        activeGateway?.metadata &&
        Array.isArray(activeGateway.metadata.descriptorSet)
      ) {
        desc = (
          activeGateway.metadata
            .descriptorSet as readonly DeclarativeToolDescriptor[]
        ).find((d) => d.name === toolName);
      }
    }

    if (!desc) {
      throw new DeclarativeAdminError(
        "ADMIN_TOOL_NOT_FOUND",
        404,
        `Tool '${toolName}' was not found in contract '${binding.contractName}'`,
      );
    }

    // Build sandboxed executor for this binding with direct un-cached execution
    const limits = binding.limits;
    const transport = binding.transport ?? this.#transport;
    const resolveHost = binding.resolveHost ?? this.#resolveHost;
    const executor = createUpstreamExecutor({
      baseUrl: binding.destinationPolicy.baseUrl,
      allowedHosts: binding.destinationPolicy.allowedHosts,
      ...(binding.destinationPolicy.allowInsecureHttp === undefined
        ? {}
        : {
            allowInsecureHttp: binding.destinationPolicy.allowInsecureHttp,
          }),
      ...(limits?.maxResponseBytes === undefined
        ? {}
        : { maxResponseBytes: limits.maxResponseBytes }),
      ...(limits?.maxRequestBytes === undefined
        ? {}
        : { maxRequestBytes: limits.maxRequestBytes }),
      ...(limits?.maxRedirects === undefined
        ? {}
        : { maxRedirects: limits.maxRedirects }),
      ...(limits?.timeoutMs === undefined
        ? {}
        : { timeoutMs: limits.timeoutMs }),
      ownerTenantId: binding.tenantId,
      ...(resolveHost === undefined ? {} : { resolveHost }),
      ...(transport === undefined ? {} : { transport }),
      ...(binding.credentialProvider === undefined
        ? {}
        : { credentialProvider: binding.credentialProvider }),
    });

    const source = new DeclarativeToolSource({
      descriptors: [{ ...desc, enabled: true }],
      executor,
      ...(binding.authSchemes === undefined
        ? {}
        : { authSchemes: binding.authSchemes }),
    });

    const [tool] = source.getTools();
    if (!tool) {
      throw new DeclarativeAdminError(
        "ADMIN_TOOL_NOT_FOUND",
        404,
        `Failed to bind tool '${toolName}' for testing`,
      );
    }

    const testArgs =
      "arguments" in dict &&
      typeof dict.arguments === "object" &&
      dict.arguments !== null
        ? (dict.arguments as Record<string, unknown>)
        : {};

    let selection: FieldSelection | undefined;
    if (
      "projection" in dict &&
      typeof dict.projection === "object" &&
      dict.projection !== null
    ) {
      selection = dict.projection as FieldSelection;
      try {
        assertFieldSelection(selection);
      } catch (error) {
        throw new DeclarativeAdminError(
          "ADMIN_REQUEST_INVALID",
          400,
          `Invalid projection: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } else if (desc.policy?.outputFields) {
      selection = desc.policy.outputFields;
    }

    const context: ToolContext = {
      tenantId: binding.tenantId,
      requestId: `test-${Date.now()}-${randomBytes(4).toString("hex")}`,
      principal: {
        id: principal.tokenId,
        scopes: desc.policy?.requiredScopes ?? [],
      },
    };

    const startTime = performance.now();
    let raw: unknown;
    try {
      raw = await tool.execute(testArgs, context);
    } catch (error) {
      const executionTimeMs = Math.round(performance.now() - startTime);
      await this.emitAudit({
        type: "admin_test_tool",
        timestamp: this.#now(),
        route,
        tokenId: principal.tokenId,
        tenantId: binding.tenantId,
        contractName: binding.contractName,
        toolName,
        reason: `test_failed:${error instanceof Error ? error.message : String(error)}`,
      });

      if (this.#storageDriver) {
        const ring = this.#storageDriver.getTelemetryRingBuffer();
        await ring
          .push({
            id: `tel-${Date.now()}-${randomBytes(4).toString("hex")}`,
            timestamp: this.#now(),
            tenantId: binding.tenantId,
            toolName,
            contractName: tool.contractName ?? binding.contractName,
            ...(tool.contractRevision !== undefined
              ? { contractRevision: tool.contractRevision }
              : {}),
            durationMs: executionTimeMs,
            isError: true,
            errorCode:
              error instanceof Error && "code" in error
                ? String((error as { code: unknown }).code)
                : "TEST_EXECUTION_FAILED",
            cached: false,
            metadata: {
              errorMessage:
                error instanceof Error ? error.message : String(error),
              source: "studio_playground",
            },
          })
          .catch(() => undefined);
      }

      return jsonResponse(400, {
        ok: false,
        toolName,
        executionTimeMs,
        error: {
          code:
            error instanceof Error && "code" in error
              ? String((error as { code: unknown }).code)
              : "TEST_EXECUTION_FAILED",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }

    const executionTimeMs = Math.round(performance.now() - startTime);

    let projected = raw;
    if (
      selection &&
      ((selection.include && selection.include.length > 0) ||
        (selection.exclude && selection.exclude.length > 0))
    ) {
      const projector = createFieldProjector();
      projected = projector.project({
        tool: {
          name: toolName,
          output: { fields: selection },
        } as unknown as ToolDefinition,
        result: raw,
        context,
      });
    }

    const rawStr = typeof raw === "string" ? raw : JSON.stringify(raw);
    const projectedStr =
      typeof projected === "string" ? projected : JSON.stringify(projected);
    const rawTokens = this.#tokenizer.count(rawStr);
    const projectedTokens = this.#tokenizer.count(projectedStr);
    const savedTokens = Math.max(0, rawTokens - projectedTokens);
    const percentSavings =
      rawTokens > 0 ? Math.round((savedTokens / rawTokens) * 100) : 0;

    await this.emitAudit({
      type: "admin_test_tool",
      timestamp: this.#now(),
      route,
      tokenId: principal.tokenId,
      tenantId: binding.tenantId,
      contractName: binding.contractName,
      toolName,
      reason: `test_success:${savedTokens}_tokens_saved`,
    });

    if (this.#storageDriver) {
      const ring = this.#storageDriver.getTelemetryRingBuffer();
      await ring
        .push({
          id: `tel-${Date.now()}-${randomBytes(4).toString("hex")}`,
          timestamp: this.#now(),
          tenantId: binding.tenantId,
          toolName,
          contractName: tool.contractName ?? binding.contractName,
          ...(tool.contractRevision !== undefined
            ? { contractRevision: tool.contractRevision }
            : {}),
          durationMs: executionTimeMs,
          isError: false,
          cached: false,
          tokenCount: projectedTokens,
          metadata: {
            rawTokens,
            projectedTokens,
            savedTokens,
            source: "studio_playground",
          },
        })
        .catch(() => undefined);
    }

    return jsonResponse(200, {
      ok: true,
      toolName,
      executionTimeMs,
      raw,
      projected,
      metrics: {
        rawTokens,
        projectedTokens,
        savedTokens,
        percentSavings,
        tokenizerId: this.#tokenizer.id,
      },
    });
  }

  private async handleCurate(
    request: Request,
    binding: DeclarativeAdminContractBinding,
    route: string,
    principal: DeclarativeAdminPrincipal,
  ): Promise<Response> {
    const body = await readJsonBody(request, this.#maxRequestBytes);
    if (typeof body !== "object" || body === null) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Curate request body must be a JSON object",
      );
    }

    const dict = body as Record<string, unknown>;
    const updates: Array<{ toolName: string; enabled: boolean }> = [];
    if ("toolName" in dict && typeof dict.toolName === "string") {
      if (typeof dict.enabled !== "boolean") {
        throw new DeclarativeAdminError(
          "ADMIN_REQUEST_INVALID",
          400,
          "Curate request body property 'enabled' must be a boolean",
        );
      }
      updates.push({
        toolName: dict.toolName,
        enabled: dict.enabled,
      });
    } else if (
      "tools" in dict &&
      typeof dict.tools === "object" &&
      dict.tools !== null
    ) {
      for (const [name, enabled] of Object.entries(
        dict.tools as Record<string, unknown>,
      )) {
        if (typeof enabled !== "boolean") {
          throw new DeclarativeAdminError(
            "ADMIN_REQUEST_INVALID",
            400,
            `Tool '${name}' enabled value must be a boolean`,
          );
        }
        updates.push({ toolName: name, enabled });
      }
    } else {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Curate request must contain 'toolName' and 'enabled', or a 'tools' map",
      );
    }

    return await this.executeCurate(binding, updates, route, principal);
  }

  private async executeCurate(
    binding: DeclarativeAdminContractBinding,
    updates: ReadonlyArray<{ toolName: string; enabled: boolean }>,
    route: string,
    principal: DeclarativeAdminPrincipal,
  ): Promise<Response> {
    if (updates.length === 0) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "No tool curation updates provided",
      );
    }

    const activeRecord = await this.readStore(() =>
      this.#store.getActive(binding.tenantId, binding.contractName),
    );

    let descriptors: readonly DeclarativeToolDescriptor[] | undefined =
      activeRecord?.descriptors;

    if (!descriptors || descriptors.length === 0) {
      const activeGateway = this.#gateway
        .getRegistry()
        .getActiveRevision(binding.tenantId, binding.contractName);
      if (
        activeGateway?.metadata &&
        Array.isArray(activeGateway.metadata.descriptorSet)
      ) {
        descriptors = activeGateway.metadata
          .descriptorSet as readonly DeclarativeToolDescriptor[];
      }
    }

    if (!descriptors || descriptors.length === 0) {
      throw new DeclarativeAdminError(
        "ADMIN_TOOL_NOT_FOUND",
        404,
        `No active descriptors found for contract '${binding.contractName}'`,
      );
    }

    const updateMap = new Map(updates.map((u) => [u.toolName, u.enabled]));
    for (const toolName of updateMap.keys()) {
      if (!descriptors.some((d) => d.name === toolName)) {
        throw new DeclarativeAdminError(
          "ADMIN_TOOL_NOT_FOUND",
          404,
          `Tool '${toolName}' was not found in contract '${binding.contractName}'`,
        );
      }
    }

    const updatedDescriptors = descriptors.map((desc) => {
      if (updateMap.has(desc.name)) {
        return {
          ...desc,
          enabled: updateMap.get(desc.name)!,
        };
      }
      return desc;
    });

    if (updatedDescriptors.every((d) => d.enabled === false)) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Cannot disable all tools: contract must have at least one active tool",
      );
    }

    const { evaluation, parsed } = evaluateDescriptorSet({
      descriptors: updatedDescriptors,
      authSchemes: binding.authSchemes,
    });

    if (!evaluation.valid) {
      return jsonResponse(422, evaluation);
    }

    const published = await this.publishParsedDescriptors(
      binding,
      parsed,
      principal.tokenId,
    );

    if (this.#onConfigSync) {
      for (const [toolName, enabled] of updateMap.entries()) {
        await this.#onConfigSync({
          tenantId: binding.tenantId,
          contractName: binding.contractName,
          toolName,
          enabled,
        });
      }
    }

    await this.emitAudit({
      type: "admin_curate",
      timestamp: this.#now(),
      route,
      tokenId: principal.tokenId,
      tenantId: binding.tenantId,
      contractName: binding.contractName,
      toolName: updates.length === 1 ? updates[0]!.toolName : undefined,
      enabled: updates.length === 1 ? updates[0]!.enabled : undefined,
      revisionId: published.revisionId,
      ...(published.gatewayRevisionId === undefined
        ? {}
        : { gatewayRevisionId: published.gatewayRevisionId }),
      toolCount: published.toolCount,
      reason: updates
        .map((u) => `${u.toolName}:${u.enabled ? "enabled" : "disabled"}`)
        .join(","),
    });

    return jsonResponse(200, {
      ok: true,
      toolName: updates.length === 1 ? updates[0]!.toolName : undefined,
      enabled: updates.length === 1 ? updates[0]!.enabled : undefined,
      updates,
      revisionId: published.revisionId,
      gatewayRevisionId: published.gatewayRevisionId,
      toolCount: published.toolCount,
    });
  }

  /**
   * Persists a candidate revision, publishes it through the gateway, and marks
   * it active. If the gateway rejects it, the candidate is marked failed so
   * the store never claims a revision that is not serving.
   */
  private async publishParsedDescriptors(
    binding: DeclarativeAdminContractBinding,
    parsed: readonly ParsedDeclarativeTool[],
    publisherId: string,
    rollbackOf?: string,
  ): Promise<DeclarativeAdminPublishedRevision> {
    const descriptors: readonly DeclarativeToolDescriptor[] = parsed.map(
      (tool) => tool.descriptor,
    );
    const tools = this.buildTools(binding, parsed);
    const toolRevisions = parsed.map((tool) => ({
      name: tool.descriptor.name,
      revision: tool.revision,
    }));
    const toolsetHash = descriptorToolsetHash(toolRevisions);
    const createdAt = this.#now();
    const record: StoredDescriptorRevision = {
      revisionId: createDescriptorRevisionId(
        binding.tenantId,
        binding.contractName,
        toolsetHash,
        createdAt,
      ),
      tenantId: binding.tenantId,
      contractName: binding.contractName,
      createdAt,
      status: "candidate",
      toolsetHash,
      descriptors,
      toolRevisions,
      publishedBy: publisherId,
      ...(rollbackOf === undefined ? {} : { rollbackOf }),
    };

    try {
      await this.#store.createRevision(record);
    } catch (error) {
      throw mapStoreFailure(error);
    }

    let revision: ContractRevision;
    try {
      revision = await this.#gateway.publishContract({
        tenantId: binding.tenantId,
        contractName: binding.contractName,
        tools,
        destinationPolicy: binding.destinationPolicy,
        ...(binding.limits === undefined ? {} : { limits: binding.limits }),
        metadata: {
          source: "declarative",
          descriptorVersion: 1,
          adminRevisionId: record.revisionId,
          descriptorSetHash: toolsetHash,
          descriptors: toolRevisions,
          descriptorSet: descriptors,
          ...(rollbackOf === undefined ? {} : { rollbackOf }),
        },
      });
    } catch (error) {
      await this.#store
        .failRevision(binding.tenantId, binding.contractName, record.revisionId)
        .catch(() => undefined);
      throw mapGatewayFailure(error);
    }

    try {
      await this.#store.activateRevision(
        binding.tenantId,
        binding.contractName,
        record.revisionId,
        revision.revisionId,
      );
    } catch (error) {
      throw mapStoreFailure(error);
    }

    return {
      ...toStoredRevisionSummary({
        ...record,
        status: "active",
        gatewayRevisionId: revision.revisionId,
      }),
      sourceHash: revision.sourceHash,
      baseUrl: revision.destinationPolicy.baseUrl,
      allowedHosts: [...revision.destinationPolicy.allowedHosts],
    };
  }

  /**
   * Republishes the active persisted revision of every bound contract into the
   * gateway. Call after constructing the gateway to recover descriptor-backed
   * tools across a restart. Per-contract failures are reported, not thrown.
   */
  async restore(): Promise<DeclarativeAdminRestoreResult> {
    const restored: DeclarativeAdminRestoreResult["restored"][number][] = [];
    const skipped: DeclarativeAdminRestoreResult["skipped"][number][] = [];
    const failures: DeclarativeAdminRestoreResult["failures"][number][] = [];

    await this.restoreSpecSources({ restored, failures });

    for (const binding of this.#bindings.values()) {
      const { tenantId, contractName } = binding;
      let active: StoredDescriptorRevision | undefined;
      try {
        active = await this.#store.getActive(tenantId, contractName);
      } catch (error) {
        failures.push({
          tenantId,
          contractName,
          revisionId: "",
          reason: describeFailure(error),
        });
        continue;
      }
      if (active === undefined) continue;

      let evaluated;
      try {
        evaluated = evaluateDescriptorSet({
          descriptors: active.descriptors,
          authSchemes: binding.authSchemes,
        });
      } catch (error) {
        failures.push({
          tenantId,
          contractName,
          revisionId: active.revisionId,
          reason: describeFailure(error),
        });
        continue;
      }
      const { evaluation, parsed } = evaluated;
      if (!evaluation.valid) {
        skipped.push({
          tenantId,
          contractName,
          revisionId: active.revisionId,
          reason: "descriptors_invalid",
        });
        continue;
      }

      const current = this.#gateway
        .getRegistry()
        .getActiveRevision(tenantId, contractName);
      if (
        current !== undefined &&
        (current.revisionId === active.gatewayRevisionId ||
          current.metadata?.descriptorSetHash === active.toolsetHash)
      ) {
        skipped.push({
          tenantId,
          contractName,
          revisionId: active.revisionId,
          reason: "already_active",
        });
        continue;
      }

      try {
        const tools = this.buildTools(binding, parsed);
        const revision = await this.#gateway.publishContract({
          tenantId,
          contractName,
          tools,
          destinationPolicy: binding.destinationPolicy,
          ...(binding.limits === undefined ? {} : { limits: binding.limits }),
          metadata: {
            source: "declarative",
            descriptorVersion: 1,
            adminRevisionId: active.revisionId,
            descriptorSetHash: active.toolsetHash,
            descriptors: active.toolRevisions,
            descriptorSet: active.descriptors,
            restored: true,
          },
        });
        await this.#store.recordGatewayRevision(
          tenantId,
          contractName,
          active.revisionId,
          revision.revisionId,
        );
        restored.push({
          tenantId,
          contractName,
          revisionId: active.revisionId,
          gatewayRevisionId: revision.revisionId,
        });
        await this.emitAudit({
          type: "admin_restore",
          timestamp: this.#now(),
          route: "startup",
          tenantId,
          contractName,
          revisionId: active.revisionId,
          gatewayRevisionId: revision.revisionId,
          toolCount: tools.length,
        });
      } catch (error) {
        failures.push({
          tenantId,
          contractName,
          revisionId: active.revisionId,
          reason: describeFailure(error),
        });
      }
    }

    await this.restoreBundles({ restored, failures });

    return { restored, skipped, failures };
  }

  private async restoreSpecSources(input: {
    readonly restored: DeclarativeAdminRestoreResult["restored"][number][];
    readonly failures: DeclarativeAdminRestoreResult["failures"][number][];
  }): Promise<void> {
    let sources: readonly StoredSpecSourceMeta[];
    try {
      sources = await this.#sourceStore.listSources();
    } catch (error) {
      input.failures.push({
        tenantId: "",
        contractName: "",
        revisionId: "",
        reason: describeFailure(error),
      });
      return;
    }
    const registry = this.#gateway.getRegistry();
    for (const source of sources) {
      const key = bindingKey(source.tenantId, source.contractName);
      let binding = this.#bindings.get(key);
      if (binding === undefined) {
        binding = sourceRecordToBinding(source);
        this.#bindings.set(key, binding);
      }
      for (const storedRevision of source.revisions) {
        if (registry.getRevision(storedRevision.revisionId) !== undefined) {
          continue;
        }
        let content: string | undefined;
        try {
          content = await this.#sourceStore.getRevisionContent(
            source.tenantId,
            source.contractName,
            storedRevision.revisionId,
          );
        } catch (error) {
          input.failures.push({
            tenantId: source.tenantId,
            contractName: source.contractName,
            revisionId: storedRevision.revisionId,
            reason: describeFailure(error),
          });
          continue;
        }
        if (content === undefined) {
          input.failures.push({
            tenantId: source.tenantId,
            contractName: source.contractName,
            revisionId: storedRevision.revisionId,
            reason: "spec_content_missing",
          });
          continue;
        }
        try {
          const revision = await this.#gateway.publishContract({
            tenantId: source.tenantId,
            contractName: source.contractName,
            source: content,
            strict: storedRevision.strict,
            destinationPolicy: binding.destinationPolicy,
            ...(binding.limits === undefined ? {} : { limits: binding.limits }),
            ...(binding.credentialProvider === undefined
              ? {}
              : {
                  authConfig: {
                    credentialProvider: binding.credentialProvider,
                  },
                }),
            metadata: {
              source: "spec_intake",
              specKind: storedRevision.sourceKind,
              ...(storedRevision.specUrl === undefined
                ? {}
                : { specUrl: storedRevision.specUrl }),
              strict: storedRevision.strict,
              specSourceHash: storedRevision.sourceHash,
              specContractRevision: storedRevision.contractRevision,
              toolSummaries: storedRevision.tools,
              diagnostics: storedRevision.diagnostics,
            },
            autoActivate: false,
          });
          input.restored.push({
            tenantId: source.tenantId,
            contractName: source.contractName,
            revisionId: storedRevision.revisionId,
            gatewayRevisionId: revision.revisionId,
          });
        } catch (error) {
          input.failures.push({
            tenantId: source.tenantId,
            contractName: source.contractName,
            revisionId: storedRevision.revisionId,
            reason: describeFailure(error),
          });
        }
      }

      const revisionStore = this.#gateway.getRevisionStore();
      const pointer = revisionStore
        ? await revisionStore
            .getActive(source.tenantId, source.contractName)
            .catch(() => null)
        : null;
      const activeRevisionId = pointer?.revisionId ?? source.activeRevisionId;
      if (
        activeRevisionId !== undefined &&
        registry.getRevision(activeRevisionId) !== undefined &&
        registry.getActiveRevision(source.tenantId, source.contractName)
          ?.revisionId !== activeRevisionId
      ) {
        try {
          await this.#gateway.activateRevision(
            source.tenantId,
            source.contractName,
            activeRevisionId,
          );
          await this.#sourceStore.setActiveRevision(
            source.tenantId,
            source.contractName,
            activeRevisionId,
          );
        } catch (error) {
          input.failures.push({
            tenantId: source.tenantId,
            contractName: source.contractName,
            revisionId: activeRevisionId,
            reason: describeFailure(error),
          });
        }
      }
    }
  }

  private async restoreBundles(input: {
    readonly restored: DeclarativeAdminRestoreResult["restored"][number][];
    readonly failures: DeclarativeAdminRestoreResult["failures"][number][];
  }): Promise<void> {
    const revisionStore = this.#gateway.getRevisionStore();
    if (revisionStore === undefined) return;
    const registry = this.#gateway.getRegistry();
    const tenants = new Set<string>();
    for (const binding of this.#bindings.values()) {
      tenants.add(binding.tenantId);
    }
    for (const stored of await this.#sourceStore
      .listSources()
      .catch(() => [])) {
      tenants.add(stored.tenantId);
    }
    for (const tenantId of tenants) {
      let storedRevisions;
      try {
        storedRevisions = await revisionStore.listRevisions(tenantId);
      } catch (error) {
        input.failures.push({
          tenantId,
          contractName: "",
          revisionId: "",
          reason: describeFailure(error),
        });
        continue;
      }
      const bundleRevisions = storedRevisions.filter((revision) =>
        isBundleContractName(revision.contractName),
      );
      const byContract = new Map<
        string,
        Array<(typeof bundleRevisions)[number]>
      >();
      for (const revision of bundleRevisions) {
        const list = byContract.get(revision.contractName) ?? [];
        list.push(revision);
        byContract.set(revision.contractName, list);
      }
      for (const [contractName, revisions] of byContract) {
        const bundleId = contractName.slice(BUNDLE_CONTRACT_PREFIX.length);
        const sorted = [...revisions].sort(
          (a, b) =>
            a.createdAt - b.createdAt ||
            a.revisionId.localeCompare(b.revisionId),
        );
        for (const storedRevision of sorted) {
          if (registry.getRevision(storedRevision.revisionId) !== undefined) {
            continue;
          }
          const definition = readBundleDefinition(storedRevision);
          if (definition === undefined) {
            input.failures.push({
              tenantId,
              contractName,
              revisionId: storedRevision.revisionId,
              reason: "bundle_definition_missing",
            });
            continue;
          }
          const proposal = isRecord(storedRevision.metadata?.proposal)
            ? storedRevision.metadata?.proposal
            : undefined;
          try {
            const revision = await this.#gateway.publishBundle({
              tenantId,
              id: bundleId,
              tools: bundleDefinitionToolReferences(definition),
              maxTools: definition.maxTools,
              autoActivate: false,
              ...(proposal !== undefined ? { metadata: { proposal } } : {}),
            });
            input.restored.push({
              tenantId,
              contractName,
              revisionId: storedRevision.revisionId,
              gatewayRevisionId: revision.revisionId,
            });
          } catch (error) {
            input.failures.push({
              tenantId,
              contractName,
              revisionId: storedRevision.revisionId,
              reason: describeFailure(error),
            });
          }
        }
        const activePointer = await revisionStore
          .getActive(tenantId, contractName)
          .catch(() => null);
        if (
          activePointer !== null &&
          registry.getRevision(activePointer.revisionId) !== undefined &&
          registry.getActiveRevision(tenantId, contractName)?.revisionId !==
            activePointer.revisionId
        ) {
          try {
            await this.#gateway.activateRevision(
              tenantId,
              contractName,
              activePointer.revisionId,
            );
          } catch (error) {
            input.failures.push({
              tenantId,
              contractName,
              revisionId: activePointer.revisionId,
              reason: describeFailure(error),
            });
          }
        }
        for (const storedRevision of sorted) {
          const local = registry.getRevision(storedRevision.revisionId);
          if (local === undefined) continue;
          if (
            storedRevision.status === "rejected" &&
            local.status === "candidate"
          ) {
            try {
              await this.#gateway.rejectRevision(
                tenantId,
                contractName,
                storedRevision.revisionId,
              );
            } catch {
              // Rejected status is advisory on restore; keep the candidate.
            }
          }
        }
        if (
          activePointer === null &&
          sorted.some((revision) => revision.status === "disabled")
        ) {
          const disabled = [...sorted]
            .reverse()
            .find((revision) => revision.status === "disabled");
          if (disabled !== undefined) {
            const local = registry.getRevision(disabled.revisionId);
            if (local !== undefined && local.status === "candidate") {
              try {
                await this.#gateway.activateRevision(
                  tenantId,
                  contractName,
                  disabled.revisionId,
                );
                await this.#gateway.disableContract(tenantId, contractName);
              } catch {
                // Disabled status is advisory on restore; commands above fail
                // closed if the revision is no longer activatable.
              }
            }
          }
        }
      }
    }
  }

  private buildTools(
    binding: DeclarativeAdminContractBinding,
    parsed: readonly ParsedDeclarativeTool[],
  ): readonly ToolDefinition[] {
    const limits = binding.limits;
    // A binding may override the admin-wide transport and resolver so one
    // admin can front upstreams that are reachable only through a specific
    // network path.
    const transport = binding.transport ?? this.#transport;
    const resolveHost = binding.resolveHost ?? this.#resolveHost;
    const executor = createUpstreamExecutor({
      baseUrl: binding.destinationPolicy.baseUrl,
      allowedHosts: binding.destinationPolicy.allowedHosts,
      ...(binding.destinationPolicy.allowInsecureHttp === undefined
        ? {}
        : {
            allowInsecureHttp: binding.destinationPolicy.allowInsecureHttp,
          }),
      ...(limits?.maxResponseBytes === undefined
        ? {}
        : { maxResponseBytes: limits.maxResponseBytes }),
      ...(limits?.maxRequestBytes === undefined
        ? {}
        : { maxRequestBytes: limits.maxRequestBytes }),
      ...(limits?.maxRedirects === undefined
        ? {}
        : { maxRedirects: limits.maxRedirects }),
      ...(limits?.timeoutMs === undefined
        ? {}
        : { timeoutMs: limits.timeoutMs }),
      ownerTenantId: binding.tenantId,
      ...(resolveHost === undefined ? {} : { resolveHost }),
      ...(transport === undefined ? {} : { transport }),
      ...(binding.credentialProvider === undefined
        ? {}
        : { credentialProvider: binding.credentialProvider }),
    });

    try {
      // Re-validates every descriptor and lowers it through the same bounded
      // executor that serves compiled contracts.
      const source = new DeclarativeToolSource({
        descriptors: parsed.map((tool) => tool.descriptor),
        executor,
        ...(binding.authSchemes === undefined
          ? {}
          : { authSchemes: binding.authSchemes }),
      });
      return source.getTools();
    } catch (error) {
      throw mapDescriptorFailure(error);
    }
  }

  private async authenticate(
    request: Request,
    url: URL,
  ): Promise<DeclarativeAdminPrincipal> {
    try {
      return authenticateAdminToken(
        this.#tokens,
        request.headers.get("authorization"),
      );
    } catch (error) {
      if (error instanceof DeclarativeAdminError) {
        await this.emitAudit({
          type: "admin_auth_failed",
          timestamp: this.#now(),
          route: `${request.method} ${url.pathname}`,
          reason: error.code,
        });
      }
      throw error;
    }
  }

  private async errorResponse(
    error: unknown,
    request: Request,
    url: URL,
  ): Promise<Response> {
    if (error instanceof DeclarativeAdminError) {
      if (!error.code.startsWith("ADMIN_AUTH")) {
        await this.emitAudit({
          type: "admin_request_rejected",
          timestamp: this.#now(),
          route: `${request.method} ${url.pathname}`,
          reason: error.code,
        });
      }
      return errorJsonResponse(error);
    }

    this.#logger?.error("Declarative admin request failed", {
      route: `${request.method} ${url.pathname}`,
      error: error instanceof Error ? error.name : "unknown",
    });
    const internal = new DeclarativeAdminError(
      "ADMIN_INTERNAL",
      500,
      "The admin request failed",
    );
    return errorJsonResponse(internal);
  }

  private async emitAudit(
    event: Omit<DeclarativeAdminAuditEvent, "type"> & {
      readonly type: DeclarativeAdminAuditEventType;
    },
  ): Promise<void> {
    if (this.#auditSink === undefined) return;
    const record: DeclarativeAdminAuditEvent = {
      type: event.type,
      timestamp: event.timestamp,
      route: event.route,
      ...(event.tokenId === undefined ? {} : { tokenId: event.tokenId }),
      ...(event.tenantId === undefined ? {} : { tenantId: event.tenantId }),
      ...(event.contractName === undefined
        ? {}
        : { contractName: event.contractName }),
      ...(event.revisionId === undefined
        ? {}
        : { revisionId: event.revisionId }),
      ...(event.gatewayRevisionId === undefined
        ? {}
        : { gatewayRevisionId: event.gatewayRevisionId }),
      ...(event.toolCount === undefined ? {} : { toolCount: event.toolCount }),
      ...(event.toolName === undefined ? {} : { toolName: event.toolName }),
      ...(event.enabled === undefined ? {} : { enabled: event.enabled }),
      ...(event.reason === undefined ? {} : { reason: event.reason }),
    };
    try {
      await this.#auditSink(record);
    } catch {
      // Audit failures must not change the admin response.
    }
  }
}

export function createDeclarativeAdmin(
  options: DeclarativeAdminOptions,
): DeclarativeAdmin {
  return new DeclarativeAdmin(options);
}

/** Convenience wrapper for programmatic use and tests. */
export async function handleDeclarativeAdminRequest(
  admin: DeclarativeAdmin,
  request: Request,
): Promise<Response> {
  return await admin.handle(request);
}

function buildBindingIndex(
  bindings: readonly DeclarativeAdminContractBinding[],
): ReadonlyMap<string, DeclarativeAdminContractBinding> {
  if (!Array.isArray(bindings)) {
    throw new TypeError("DeclarativeAdmin contracts must be an array");
  }
  const index = new Map<string, DeclarativeAdminContractBinding>();
  for (const binding of bindings) {
    if (
      typeof binding !== "object" ||
      binding === null ||
      typeof binding.tenantId !== "string" ||
      binding.tenantId.trim().length === 0 ||
      hasControlCharacters(binding.tenantId)
    ) {
      throw new TypeError(
        "Each admin contract binding requires a non-empty tenantId without control characters",
      );
    }
    if (!CONTRACT_NAME.test(binding.contractName)) {
      throw new TypeError(
        `Admin contract name '${binding.contractName}' is invalid. Must be 1-64 alphanumeric characters, hyphens, or underscores`,
      );
    }
    const policy = binding.destinationPolicy;
    if (
      typeof policy !== "object" ||
      policy === null ||
      typeof policy.baseUrl !== "string" ||
      policy.baseUrl.length === 0 ||
      !Array.isArray(policy.allowedHosts) ||
      policy.allowedHosts.length === 0 ||
      policy.allowedHosts.some(
        (host: unknown) => typeof host !== "string" || host.length === 0,
      )
    ) {
      throw new TypeError(
        `Admin contract '${binding.contractName}' requires a destination policy with a baseUrl and non-empty allowedHosts`,
      );
    }
    const key = bindingKey(binding.tenantId, binding.contractName);
    if (index.has(key)) {
      throw new TypeError(
        `Admin contract binding for tenant '${binding.tenantId}' and contract '${binding.contractName}' is duplicated`,
      );
    }
    index.set(key, binding);
  }
  return index;
}

function bindingKey(tenantId: string, contractName: string): string {
  return `${tenantId}\u0000${contractName}`;
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) <= 0x1f) return true;
  }
  return false;
}

function splitPath(pathname: string): readonly string[] {
  const raw = pathname.split("/").filter((segment) => segment.length > 0);
  return raw.map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Request path contains invalid percent-encoding",
      );
    }
  });
}

function assertMethod(request: Request, allowed: readonly string[]): void {
  if (!allowed.includes(request.method)) {
    throw new DeclarativeAdminError(
      "ADMIN_METHOD_NOT_ALLOWED",
      405,
      `Method ${request.method} is not allowed for this route`,
      [],
      allowed,
    );
  }
}

function routeNotFound(request: Request): DeclarativeAdminError {
  return new DeclarativeAdminError(
    "ADMIN_ROUTE_NOT_FOUND",
    404,
    `No admin route matches ${request.method} ${new URL(request.url).pathname}`,
  );
}

interface SpecIntakeDestination {
  readonly baseUrl?: string | undefined;
  readonly allowedHosts?: readonly string[] | undefined;
  readonly allowInsecureHttp?: boolean | undefined;
}

interface SpecIntakeInput {
  readonly contract?: string | undefined;
  readonly kind: "upload" | "content" | "url";
  readonly content: string;
  readonly url: string;
  readonly strict: boolean;
  readonly activate: boolean;
  readonly destination?: SpecIntakeDestination | undefined;
}

function parseOptionalContract(
  value: unknown,
  fromMultipart = false,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (fromMultipart && typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value !== "string") {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Spec intake 'contract' must be a string",
    );
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseSpecDestination(
  record: Record<string, unknown>,
  fromMultipart = false,
): SpecIntakeDestination | undefined {
  const rawBaseUrl = record.baseUrl;
  const rawAllowedHosts = record.allowedHosts;
  const rawAllowInsecure = record.allowInsecureHttp;
  let baseUrl: string | undefined;
  if (rawBaseUrl !== undefined) {
    if (typeof rawBaseUrl !== "string" || rawBaseUrl.trim().length === 0) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Spec intake 'baseUrl' must be a non-empty string",
      );
    }
    baseUrl = rawBaseUrl.trim();
  }
  let allowedHosts: string[] | undefined;
  if (rawAllowedHosts !== undefined) {
    if (fromMultipart && typeof rawAllowedHosts === "string") {
      allowedHosts = rawAllowedHosts
        .split(/[\s,]+/)
        .map((host) => host.trim())
        .filter((host) => host.length > 0);
    } else if (Array.isArray(rawAllowedHosts)) {
      if (
        rawAllowedHosts.some(
          (host) => typeof host !== "string" || host.trim().length === 0,
        )
      ) {
        throw new DeclarativeAdminError(
          "ADMIN_REQUEST_INVALID",
          400,
          "Spec intake 'allowedHosts' must be an array of non-empty strings",
        );
      }
      allowedHosts = rawAllowedHosts.map((host) => host.trim());
    } else {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Spec intake 'allowedHosts' must be an array of non-empty strings",
      );
    }
  }
  let allowInsecureHttp: boolean | undefined;
  if (rawAllowInsecure !== undefined) {
    if (typeof rawAllowInsecure === "boolean") {
      allowInsecureHttp = rawAllowInsecure;
    } else if (
      fromMultipart &&
      (rawAllowInsecure === "true" || rawAllowInsecure === "false")
    ) {
      allowInsecureHttp = rawAllowInsecure === "true";
    } else {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Spec intake 'allowInsecureHttp' must be a boolean",
      );
    }
  }
  if (baseUrl === undefined) {
    if (allowedHosts !== undefined || allowInsecureHttp !== undefined) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Spec intake destination fields require 'baseUrl'",
      );
    }
    return undefined;
  }
  return {
    baseUrl,
    ...(allowedHosts !== undefined ? { allowedHosts } : {}),
    ...(allowInsecureHttp !== undefined ? { allowInsecureHttp } : {}),
  };
}

function parseBooleanFlag(
  value: unknown,
  name: string,
  fromMultipart = false,
  defaultValue = false,
): boolean {
  if (value === undefined) return defaultValue;
  if (typeof value === "boolean") return value;
  if (fromMultipart && typeof value === "string") {
    if (value === "true") return true;
    if (value === "false") return false;
  }
  throw new DeclarativeAdminError(
    "ADMIN_REQUEST_INVALID",
    400,
    `'${name}' must be a boolean`,
  );
}

async function readSpecIntakeInput(
  request: Request,
  maxBytes: number,
): Promise<SpecIntakeInput> {
  const contentType = request.headers.get("content-type");
  if (contentType === null) {
    throw new DeclarativeAdminError(
      "ADMIN_MEDIA_TYPE_UNSUPPORTED",
      415,
      "Content-Type must be application/json or multipart/form-data",
    );
  }
  const mime = contentType.split(";")[0]?.trim().toLowerCase();
  if (mime === "application/json") {
    const body = await readJsonBody(request, maxBytes);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Spec intake request body must be a JSON object",
      );
    }
    const record = body as Record<string, unknown>;
    const contract = parseOptionalContract(record.contract);
    const strict = parseStrictFlag(record.strict);
    const activate = parseBooleanFlag(record.activate, "activate");
    const destination = parseSpecDestination(record);
    const hasContent = record.content !== undefined;
    const hasUrl = record.url !== undefined;
    if (hasContent === hasUrl) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Spec intake requires exactly one of 'content' or 'url'",
      );
    }
    if (hasContent) {
      if (typeof record.content !== "string") {
        throw new DeclarativeAdminError(
          "ADMIN_REQUEST_INVALID",
          400,
          "Spec intake 'content' must be a string",
        );
      }
      return {
        ...(contract !== undefined ? { contract } : {}),
        kind: "content",
        content: record.content,
        url: "",
        strict,
        activate,
        ...(destination !== undefined ? { destination } : {}),
      };
    }
    if (typeof record.url !== "string" || record.url.length === 0) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Spec intake 'url' must be a non-empty string",
      );
    }
    return {
      ...(contract !== undefined ? { contract } : {}),
      kind: "url",
      content: "",
      url: record.url,
      strict,
      activate,
      ...(destination !== undefined ? { destination } : {}),
    };
  }

  if (mime === "multipart/form-data") {
    const bytes = await readBoundedRequestBody(request, maxBytes);
    let form: FormData;
    try {
      const body = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(body).set(bytes);
      form = await new Response(body, {
        headers: { "content-type": contentType },
      }).formData();
    } catch {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Request body must be valid multipart/form-data",
      );
    }
    const contract = parseOptionalContract(form.get("contract"), true);
    const strictRaw = form.get("strict");
    const strict = parseStrictFlag(
      typeof strictRaw === "string" ? strictRaw : undefined,
      true,
    );
    const activateRaw = form.get("activate");
    const activate = parseBooleanFlag(
      typeof activateRaw === "string" ? activateRaw : undefined,
      "activate",
      true,
    );
    const destination = parseSpecDestination(
      {
        baseUrl: form.get("baseUrl") ?? undefined,
        allowedHosts: form.get("allowedHosts") ?? undefined,
        allowInsecureHttp: form.get("allowInsecureHttp") ?? undefined,
      },
      true,
    );
    const file = form.get("file");
    const contentField = form.get("content");
    const urlField = form.get("url");
    let provided = 0;
    if (file !== null) provided += 1;
    if (typeof contentField === "string" && contentField.length > 0)
      provided += 1;
    if (typeof urlField === "string" && urlField.length > 0) provided += 1;
    if (provided !== 1) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Spec upload requires exactly one 'file', 'content', or 'url' part",
      );
    }
    if (typeof urlField === "string" && urlField.length > 0) {
      return {
        ...(contract !== undefined ? { contract } : {}),
        kind: "url",
        content: "",
        url: urlField,
        strict,
        activate,
        ...(destination !== undefined ? { destination } : {}),
      };
    }
    if (typeof contentField === "string" && contentField.length > 0) {
      return {
        ...(contract !== undefined ? { contract } : {}),
        kind: "content",
        content: contentField,
        url: "",
        strict,
        activate,
        ...(destination !== undefined ? { destination } : {}),
      };
    }
    if (file === null || typeof file === "string") {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Spec upload 'file' part must be a file",
      );
    }
    if (file.size > maxBytes) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_TOO_LARGE",
        413,
        `Request body exceeds the ${maxBytes} byte limit`,
      );
    }
    return {
      ...(contract !== undefined ? { contract } : {}),
      kind: "upload",
      content: await file.text(),
      url: "",
      strict,
      activate,
      ...(destination !== undefined ? { destination } : {}),
    };
  }

  throw new DeclarativeAdminError(
    "ADMIN_MEDIA_TYPE_UNSUPPORTED",
    415,
    "Content-Type must be application/json or multipart/form-data",
  );
}

function sourceRecordToBinding(
  record: StoredSpecSourceMeta,
): DeclarativeAdminContractBinding {
  return {
    tenantId: record.tenantId,
    contractName: record.contractName,
    destinationPolicy: {
      baseUrl: record.destinationPolicy.baseUrl,
      allowedHosts: [...record.destinationPolicy.allowedHosts],
      ...(record.destinationPolicy.allowInsecureHttp !== undefined
        ? { allowInsecureHttp: record.destinationPolicy.allowInsecureHttp }
        : {}),
    },
    ...(record.limits !== undefined ? { limits: { ...record.limits } } : {}),
  };
}

function buildSpecDestinationPolicy(
  destination: SpecIntakeDestination,
): ContractDestinationPolicy {
  const baseUrl = destination.baseUrl;
  if (baseUrl === undefined || baseUrl.trim().length === 0) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Spec intake 'baseUrl' must be a non-empty string",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Spec intake 'baseUrl' must be a valid absolute URL",
    );
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Spec intake 'baseUrl' must use http or https",
    );
  }
  const allowInsecureHttp = destination.allowInsecureHttp === true;
  if (parsed.protocol === "http:" && !allowInsecureHttp) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Spec intake 'baseUrl' with http requires 'allowInsecureHttp: true'",
    );
  }
  const baseHost = normalizeAllowedHost(parsed.hostname);
  const hosts = [
    baseHost,
    ...(destination.allowedHosts ?? []).map((host) =>
      normalizeAllowedHost(host),
    ),
  ];
  return {
    baseUrl,
    allowedHosts: [...new Set(hosts)],
    ...(allowInsecureHttp ? { allowInsecureHttp: true } : {}),
  };
}

function deriveContractNameFromSpec(content: string): string {
  let title: string | undefined;
  try {
    const parsed = JSON.parse(content) as { info?: { title?: unknown } };
    if (typeof parsed?.info?.title === "string") {
      title = parsed.info.title;
    }
  } catch {
    const match = content.match(/^\s*title:\s*["']?([^"'\n#]+)/m);
    if (match?.[1] !== undefined) title = match[1];
  }
  const slug = (title ?? "api")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug.length > 0 ? slug : "api";
}

function parseStrictFlag(value: unknown, fromMultipart = false): boolean {
  if (value === undefined) return true;
  if (typeof value === "boolean") return value;
  if (fromMultipart && typeof value === "string") {
    if (value === "true") return true;
    if (value === "false") return false;
  }
  throw new DeclarativeAdminError(
    "ADMIN_REQUEST_INVALID",
    400,
    "'strict' must be a boolean",
  );
}

async function readBoundedRequestBody(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isInteger(length) || length < 0) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Content-Length must be a non-negative integer",
      );
    }
    if (length > maxBytes) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_TOO_LARGE",
        413,
        `Request body exceeds the ${maxBytes} byte limit`,
      );
    }
  }
  if (request.body === null) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "A request body is required",
    );
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_TOO_LARGE",
        413,
        `Request body exceeds the ${maxBytes} byte limit`,
      );
    }
    chunks.push(value);
  }
  if (total === 0) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "A request body is required",
    );
  }
  return concatChunks(chunks, total);
}

function assertSpecUrlWithinPolicy(
  url: URL,
  policy: ContractDestinationPolicy,
): void {
  if (url.username.length > 0 || url.password.length > 0) {
    throw new Error("Specification URL must not contain credentials");
  }
  let base: URL;
  try {
    base = new URL(policy.baseUrl);
  } catch {
    throw new Error("Contract destination baseUrl is not a valid URL");
  }
  if (url.protocol !== base.protocol) {
    throw new Error(
      `Specification URL must use ${base.protocol.replace(":", "")}`,
    );
  }
  if (url.protocol === "http:" && policy.allowInsecureHttp !== true) {
    throw new Error("Plain HTTP is disabled for specification URLs");
  }
  let hostname: string;
  try {
    hostname = normalizeHostname(url.hostname);
  } catch {
    throw new Error("Specification URL hostname is invalid");
  }
  const allowedHosts = new Set(
    policy.allowedHosts.map((host) => normalizeAllowedHost(host)),
  );
  if (!allowedHosts.has(hostname)) {
    throw new Error(
      `Specification host '${hostname}' is not in the contract destination allowlist`,
    );
  }
  if (effectiveUrlPort(url) !== effectiveUrlPort(base)) {
    throw new Error(
      "Specification URL port is not allowed by destination policy",
    );
  }
}

function effectiveUrlPort(url: URL): number {
  if (url.port.length > 0) return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

async function readJsonBody(
  request: Request,
  maxBytes: number,
): Promise<unknown> {
  const contentType = request.headers.get("content-type");
  if (contentType === null) {
    throw new DeclarativeAdminError(
      "ADMIN_MEDIA_TYPE_UNSUPPORTED",
      415,
      "Content-Type must be application/json",
    );
  }
  const mime = contentType.split(";")[0]?.trim().toLowerCase();
  if (mime !== "application/json") {
    throw new DeclarativeAdminError(
      "ADMIN_MEDIA_TYPE_UNSUPPORTED",
      415,
      "Content-Type must be application/json",
    );
  }

  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isInteger(length) || length < 0) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "Content-Length must be a non-negative integer",
      );
    }
    if (length > maxBytes) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_TOO_LARGE",
        413,
        `Request body exceeds the ${maxBytes} byte limit`,
      );
    }
  }

  if (request.body === null) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "A JSON request body is required",
    );
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_TOO_LARGE",
        413,
        `Request body exceeds the ${maxBytes} byte limit`,
      );
    }
    chunks.push(value);
  }

  if (total === 0) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "A JSON request body is required",
    );
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(
      concatChunks(chunks, total),
    );
  } catch {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Request body must be UTF-8 encoded JSON",
    );
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Request body must be valid JSON",
    );
  }
}

function concatChunks(
  chunks: readonly Uint8Array[],
  total: number,
): Uint8Array {
  const buffer = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return buffer;
}

function readDescriptors(body: unknown): readonly unknown[] {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Request body must be a JSON object",
    );
  }
  const descriptors = (body as { descriptors?: unknown }).descriptors;
  if (!Array.isArray(descriptors)) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Request body must contain a 'descriptors' array",
    );
  }
  if (descriptors.length > MAX_DECLARATIVE_DESCRIPTORS) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      `At most ${MAX_DECLARATIVE_DESCRIPTORS} descriptors may be submitted at once`,
    );
  }
  return descriptors;
}

function mapDescriptorFailure(error: unknown): DeclarativeAdminError {
  if (error instanceof DeclarativeDescriptorError) {
    return new DeclarativeAdminError(
      "ADMIN_DESCRIPTOR_INVALID",
      422,
      error.message,
      error.issues,
    );
  }
  if (error instanceof DeclarativeAdminError) return error;
  return new DeclarativeAdminError(
    "ADMIN_PUBLISH_FAILED",
    500,
    "Descriptors could not be lowered for publication",
  );
}

function mapGatewayFailure(error: unknown): DeclarativeAdminError {
  if (error instanceof GatewayError) {
    const status =
      error.code === "DESTINATION_INVALID"
        ? 400
        : error.code === "REVISION_CONFLICT" ||
            error.code === "POLICY_VIOLATION" ||
            error.code === "TENANT_MISMATCH" ||
            error.code === "INVALID_REVISION_STATE" ||
            error.code === "BUNDLE_EMPTY" ||
            error.code === "BUNDLE_TOO_LARGE" ||
            error.code === "TOOL_NAME_COLLISION"
          ? 409
          : error.code === "COMPILATION_FAILED"
            ? 422
            : 404;
    return new DeclarativeAdminError(
      status === 409 ? "ADMIN_PUBLISH_CONFLICT" : "ADMIN_PUBLISH_FAILED",
      status,
      error.message,
    );
  }
  return new DeclarativeAdminError(
    "ADMIN_PUBLISH_FAILED",
    500,
    "The contract could not be published",
  );
}

function readGatewayRevisionId(body: unknown): string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Request body must be a JSON object",
    );
  }
  const revisionId = (body as { revisionId?: unknown }).revisionId;
  if (
    typeof revisionId !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(revisionId)
  ) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Request body must contain a bundle 'revisionId'",
    );
  }
  return revisionId;
}

interface BundleProposalMetadata {
  readonly proposedBy: string;
  readonly proposalReason?: string | undefined;
  readonly createdAt: number;
  readonly estimatedTokenSavings?: number | undefined;
}

function readBundleProposalMetadata(
  revision: Pick<ContractRevision, "metadata">,
): BundleProposalMetadata | undefined {
  const raw = revision.metadata?.proposal;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.proposedBy !== "string" || record.proposedBy.length === 0) {
    return undefined;
  }
  if (
    typeof record.createdAt !== "number" ||
    !Number.isFinite(record.createdAt)
  ) {
    return undefined;
  }
  if (
    record.proposalReason !== undefined &&
    typeof record.proposalReason !== "string"
  ) {
    return undefined;
  }
  if (
    record.estimatedTokenSavings !== undefined &&
    typeof record.estimatedTokenSavings !== "number"
  ) {
    return undefined;
  }
  return {
    proposedBy: record.proposedBy,
    createdAt: record.createdAt,
    ...(record.proposalReason !== undefined
      ? { proposalReason: record.proposalReason }
      : {}),
    ...(record.estimatedTokenSavings !== undefined
      ? { estimatedTokenSavings: record.estimatedTokenSavings }
      : {}),
  };
}

function toEditableBundleDefinitionFromReferences(
  references: readonly BundleToolReference[],
  maxTools: number,
): DeclarativeAdminBundleDefinition {
  return {
    maxTools,
    tools: references.map((reference) => ({
      contract: reference.contract,
      tool: reference.tool,
      revisionId: reference.revisionId ?? "",
      ...(reference.name !== undefined ? { name: reference.name } : {}),
      ...(reference.prefix !== undefined ? { prefix: reference.prefix } : {}),
      ...(reference.description !== undefined
        ? { description: reference.description }
        : {}),
      ...(reference.projection !== undefined
        ? { projection: reference.projection }
        : {}),
      ...(reference.cache !== undefined ? { cache: reference.cache } : {}),
    })),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function latestByCreatedAt<T extends { readonly createdAt: number }>(
  items: readonly T[],
): T | undefined {
  let latest: T | undefined;
  for (const item of items) {
    if (latest === undefined || item.createdAt >= latest.createdAt) {
      latest = item;
    }
  }
  return latest;
}

function toEditableBundleDefinition(
  definition: BundleDefinition | undefined,
): DeclarativeAdminBundleDefinition {
  const maxTools = definition?.maxTools ?? DEFAULT_BUNDLE_MAX_TOOLS;
  const tools: DeclarativeAdminBundleDefinitionTool[] = definition
    ? bundleDefinitionToolReferences(definition).map((reference) => ({
        contract: reference.contract,
        tool: reference.tool,
        revisionId: reference.revisionId ?? "",
        ...(reference.name !== undefined ? { name: reference.name } : {}),
        ...(reference.prefix !== undefined ? { prefix: reference.prefix } : {}),
        ...(reference.description !== undefined
          ? { description: reference.description }
          : {}),
        ...(reference.projection !== undefined
          ? { projection: reference.projection }
          : {}),
        ...(reference.cache !== undefined ? { cache: reference.cache } : {}),
      }))
    : [];
  return { maxTools, tools };
}

function bundleDiffToolsFromRevision(
  revision: ContractRevision | undefined,
): BundleDiffTool[] {
  if (!revision) return [];
  const definition = readBundleDefinition(revision);
  return revision.tools.map((tool) => {
    const entry = definition?.tools.find((item) => item.name === tool.name);
    const projection = entry?.projection ?? tool.output?.fields;
    const cache = entry?.cache ?? tool.cache;
    return {
      name: tool.name,
      description: tool.description,
      source: entry
        ? `${entry.contract}.${entry.tool}@${entry.revisionId}`
        : "",
      ...(projection !== undefined ? { projection } : {}),
      ...(cache !== undefined ? { cache } : {}),
    };
  });
}

function bundleDiffToolsFromResolved(
  resolved: ResolvedBundleSelection,
): BundleDiffTool[] {
  return resolved.tools.map((tool, index) => {
    const entry = resolved.definition.tools[index];
    const projection = tool.output?.fields ?? entry?.projection;
    const cache = tool.cache ?? entry?.cache;
    return {
      name: tool.name,
      description: tool.description,
      source: entry
        ? `${entry.contract}.${entry.tool}@${entry.revisionId}`
        : "",
      ...(projection !== undefined ? { projection } : {}),
      ...(cache !== undefined ? { cache } : {}),
    };
  });
}

function toBundleProposalSummary(
  tenantId: string,
  bundleId: string,
  revision: ContractRevision,
  proposal: BundleProposalMetadata,
): DeclarativeAdminBundleProposalSummary {
  const definition = readBundleDefinition(revision);
  return {
    revisionId: revision.revisionId,
    bundleId,
    tenantId,
    contractName: revision.contractName,
    createdAt: proposal.createdAt,
    status: revision.status,
    proposedBy: proposal.proposedBy,
    ...(proposal.proposalReason !== undefined
      ? { proposalReason: proposal.proposalReason }
      : {}),
    ...(proposal.estimatedTokenSavings !== undefined
      ? { estimatedTokenSavings: proposal.estimatedTokenSavings }
      : {}),
    toolCount: revision.tools.length,
    toolNames: revision.tools.map((tool) => tool.name),
    sourceRevisionIds: [
      ...new Set((definition?.tools ?? []).map((entry) => entry.revisionId)),
    ],
    destination: {
      baseUrl: revision.destinationPolicy.baseUrl,
      allowedHosts: [...revision.destinationPolicy.allowedHosts],
    },
    requiredScopes: [...(revision.authConfig?.requiredScopes ?? [])],
  };
}

function readToolOperationMeta(
  metadata: Readonly<Record<string, unknown>> | undefined,
): Map<string, { method?: string; path?: string }> {
  const result = new Map<string, { method?: string; path?: string }>();
  if (!metadata) return result;
  const set = (name: string, method?: string, path?: string): void => {
    if (!name) return;
    const current = result.get(name) ?? {};
    result.set(name, {
      ...((method ?? current.method !== undefined)
        ? { method: method ?? current.method }
        : {}),
      ...((path ?? current.path !== undefined)
        ? { path: path ?? current.path }
        : {}),
    });
  };
  if (Array.isArray(metadata.toolSummaries)) {
    for (const raw of metadata.toolSummaries) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw))
        continue;
      const item = raw as Record<string, unknown>;
      if (typeof item.name === "string") {
        set(
          item.name,
          typeof item.method === "string" ? item.method : undefined,
          typeof item.path === "string" ? item.path : undefined,
        );
      }
    }
  }
  if (Array.isArray(metadata.descriptorSet)) {
    for (const raw of metadata.descriptorSet) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw))
        continue;
      const item = raw as Record<string, unknown>;
      const request = item.request as Record<string, unknown> | undefined;
      if (typeof item.name === "string" && request) {
        set(
          item.name,
          typeof request.method === "string"
            ? request.method.toLowerCase()
            : undefined,
          typeof request.path === "string" ? request.path : undefined,
        );
      }
    }
  }
  const methods =
    typeof metadata.operationMethods === "object" &&
    metadata.operationMethods !== null &&
    !Array.isArray(metadata.operationMethods)
      ? (metadata.operationMethods as Record<string, unknown>)
      : undefined;
  const paths =
    typeof metadata.operationPaths === "object" &&
    metadata.operationPaths !== null &&
    !Array.isArray(metadata.operationPaths)
      ? (metadata.operationPaths as Record<string, unknown>)
      : undefined;
  for (const [name, method] of Object.entries(methods ?? {})) {
    if (typeof method === "string") set(name, method, undefined);
  }
  for (const [name, path] of Object.entries(paths ?? {})) {
    if (typeof path === "string") set(name, undefined, path);
  }
  return result;
}

function readOperationMethod(
  metadata: Readonly<Record<string, unknown>> | undefined,
  toolName: string,
): string | undefined {
  return readToolOperationMeta(metadata).get(toolName)?.method;
}

function editableToolVisibleName(
  tool: DeclarativeAdminBundleDefinitionTool,
): string {
  const base = tool.name ?? tool.tool;
  return tool.prefix !== undefined ? `${tool.prefix}__${base}` : base;
}

function editableToolToReference(
  tool: DeclarativeAdminBundleDefinitionTool,
): BundleToolReference {
  return {
    contract: tool.contract,
    tool: tool.tool,
    revisionId: tool.revisionId,
    ...(tool.name !== undefined ? { name: tool.name } : {}),
    ...(tool.prefix !== undefined ? { prefix: tool.prefix } : {}),
    ...(tool.description !== undefined
      ? { description: tool.description }
      : {}),
    ...(tool.projection !== undefined ? { projection: tool.projection } : {}),
    ...(tool.cache !== undefined ? { cache: tool.cache } : {}),
  };
}

function applyBundleSuggestions(
  definition: DeclarativeAdminBundleDefinition,
  suggestions: readonly DeclarativeAdminBundleSuggestion[],
): DeclarativeAdminBundleDefinition {
  let tools = definition.tools.map((tool) => ({ ...tool }));
  const unused = new Set(
    suggestions
      .filter((suggestion) => suggestion.kind === "remove_unused_tool")
      .map((suggestion) => suggestion.toolName),
  );
  if (unused.size > 0) {
    const remaining = tools.filter(
      (tool) => !unused.has(editableToolVisibleName(tool)),
    );
    if (remaining.length > 0) {
      tools = remaining;
    }
  }
  for (const suggestion of suggestions) {
    const apply = suggestion.apply;
    if (apply === undefined) continue;
    const index = tools.findIndex(
      (tool) => editableToolVisibleName(tool) === suggestion.toolName,
    );
    if (index < 0) continue;
    const current = tools[index]!;
    if (apply.action === "set_projection") {
      tools[index] = { ...current, projection: apply.projection };
    } else if (apply.action === "set_cache") {
      tools[index] = {
        ...current,
        cache: { ttlSeconds: apply.ttlSeconds },
      };
    }
  }
  return { maxTools: definition.maxTools, tools };
}

function readBundlePublishInput(body: unknown): {
  readonly id: string;
  readonly tools: readonly BundleToolReference[];
  readonly maxTools?: number | undefined;
  readonly autoActivate?: boolean | undefined;
} {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Request body must be a JSON object",
    );
  }
  const record = body as Record<string, unknown>;
  const id = record.id;
  if (typeof id !== "string" || id.trim().length === 0) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Request body must contain a non-empty 'id'",
    );
  }
  const rawTools = record.tools;
  if (!Array.isArray(rawTools)) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Request body must contain a 'tools' array",
    );
  }
  const tools: BundleToolReference[] = rawTools.map((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        `Bundle tool reference ${index} must be an object`,
      );
    }
    const raw = entry as Record<string, unknown>;
    if (typeof raw.contract !== "string" || raw.contract.length === 0) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        `Bundle tool reference ${index} requires a non-empty 'contract'`,
      );
    }
    if (typeof raw.tool !== "string" || raw.tool.length === 0) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        `Bundle tool reference ${index} requires a non-empty 'tool'`,
      );
    }
    const parsed: Record<string, unknown> = {
      contract: raw.contract,
      tool: raw.tool,
    };
    for (const key of [
      "revisionId",
      "name",
      "prefix",
      "description",
    ] as const) {
      const value = raw[key];
      if (value === undefined) continue;
      if (typeof value !== "string") {
        throw new DeclarativeAdminError(
          "ADMIN_REQUEST_INVALID",
          400,
          `Bundle tool reference ${index} '${key}' must be a string`,
        );
      }
      parsed[key] = value;
    }
    if (raw.projection !== undefined) {
      try {
        assertFieldSelection(raw.projection);
      } catch (error) {
        throw new DeclarativeAdminError(
          "ADMIN_REQUEST_INVALID",
          400,
          `Bundle tool reference ${index} has an invalid projection: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      parsed.projection = raw.projection;
    }
    if (raw.cache !== undefined) {
      const cache = raw.cache as { ttlSeconds?: unknown } | null;
      if (
        typeof cache !== "object" ||
        cache === null ||
        typeof cache.ttlSeconds !== "number"
      ) {
        throw new DeclarativeAdminError(
          "ADMIN_REQUEST_INVALID",
          400,
          `Bundle tool reference ${index} 'cache' must be an object with numeric ttlSeconds`,
        );
      }
      parsed.cache = raw.cache;
    }
    return parsed as unknown as BundleToolReference;
  });

  const input: {
    id: string;
    tools: readonly BundleToolReference[];
    maxTools?: number;
    autoActivate?: boolean;
  } = { id, tools };
  if (record.maxTools !== undefined) {
    if (
      typeof record.maxTools !== "number" ||
      !Number.isInteger(record.maxTools)
    ) {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "'maxTools' must be an integer",
      );
    }
    input.maxTools = record.maxTools;
  }
  if (record.autoActivate !== undefined) {
    if (typeof record.autoActivate !== "boolean") {
      throw new DeclarativeAdminError(
        "ADMIN_REQUEST_INVALID",
        400,
        "'autoActivate' must be a boolean",
      );
    }
    input.autoActivate = record.autoActivate;
  }
  return input;
}

function readRevisionId(body: unknown): string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Request body must be a JSON object",
    );
  }
  const revisionId = (body as { revisionId?: unknown }).revisionId;
  if (
    typeof revisionId !== "string" ||
    !/^dset_[0-9a-f]{16}$/.test(revisionId)
  ) {
    throw new DeclarativeAdminError(
      "ADMIN_REQUEST_INVALID",
      400,
      "Request body must contain a stored 'revisionId' (dset_…)",
    );
  }
  return revisionId;
}

const STORE_FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  STORE_IO: "Descriptor revision storage is unavailable",
  STORE_CORRUPT: "Descriptor revision storage is corrupt",
  STORE_TOO_LARGE: "Descriptor revision storage is full",
  STORE_DUPLICATE: "The descriptor revision already exists",
  STORE_STATE_INVALID: "The descriptor revision is not in a valid state",
  STORE_LIMIT_EXCEEDED: "Descriptor revision limit reached for this contract",
  STORE_NOT_FOUND: "The descriptor revision was not found",
};

function mapStoreFailure(error: unknown): DeclarativeAdminError {
  if (error instanceof DeclarativeAdminError) return error;
  if (error instanceof DescriptorStoreError) {
    const status =
      error.code === "STORE_NOT_FOUND"
        ? 404
        : error.code === "STORE_TOO_LARGE"
          ? 413
          : error.code === "STORE_DUPLICATE" ||
              error.code === "STORE_STATE_INVALID" ||
              error.code === "STORE_LIMIT_EXCEEDED"
            ? 409
            : 500;
    const code =
      error.code === "STORE_NOT_FOUND"
        ? "ADMIN_REVISION_UNKNOWN"
        : status === 409
          ? "ADMIN_REVISION_CONFLICT"
          : "ADMIN_STORE_FAILURE";
    return new DeclarativeAdminError(
      code,
      status,
      STORE_FAILURE_MESSAGES[error.code] ??
        "Descriptor revision storage failed",
    );
  }
  return new DeclarativeAdminError(
    "ADMIN_STORE_FAILURE",
    500,
    "Descriptor revision storage failed",
  );
}

function describeFailure(error: unknown): string {
  if (error instanceof DescriptorStoreError) return error.code;
  if (error instanceof GatewayError) return error.code;
  if (error instanceof DeclarativeDescriptorError) return error.code;
  if (error instanceof DeclarativeAdminError) return error.code;
  return error instanceof Error ? error.name : "unknown";
}

function jsonResponse(
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...SECURITY_HEADERS,
      ...headers,
    },
  });
}

function errorJsonResponse(error: DeclarativeAdminError): Response {
  const issues: readonly DeclarativeDescriptorIssue[] = error.issues;
  return jsonResponse(
    error.status,
    {
      ...error.details,
      error: {
        code: error.code,
        message: error.message,
        ...(issues.length === 0 ? {} : { issues }),
      },
    },
    error.allow.length === 0 ? {} : { allow: error.allow.join(", ") },
  );
}

function htmlResponse(html: string): Response {
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      ...UI_HEADERS,
    },
  });
}

function assetResponse(name: "app.js" | "app.css", content: string): Response {
  return new Response(content, {
    status: 200,
    headers: {
      "content-type":
        name === "app.js"
          ? "text/javascript; charset=utf-8"
          : "text/css; charset=utf-8",
      ...UI_HEADERS,
    },
  });
}
