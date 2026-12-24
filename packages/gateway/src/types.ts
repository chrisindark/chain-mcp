import type {
  Authorizer,
  FieldSelection,
  JsonSchema,
  Logger,
  MetricsSink,
  RateLimiter,
  ResultProjector,
  RuntimeCacheOptions,
  Tokenizer,
  ToolAnnotations,
  ToolCachePolicy,
  ToolDefinition,
  ToolTracer,
} from "@chainmcp/core";
import type { HostResolver, UpstreamTransport } from "@chainmcp/executor";
import type { UpstreamCredentialProvider } from "@chainmcp/auth";

export type ContractRevisionStatus =
  | "candidate"
  | "active"
  | "disabled"
  | "superseded"
  | "rolled_back"
  | "rejected";

/**
 * How contract revision IDs are derived.
 *
 * - `process`: timestamp plus a per-registry counter. Two replicas that publish
 *   the same contract independently get different IDs, so they cannot share
 *   revision-partitioned caches.
 * - `content`: a digest of the revision's content and policy. Two replicas that
 *   publish the same contract independently get the same ID and can share
 *   revision-partitioned caches. Republishing unchanged content returns the
 *   existing revision instead of recording a duplicate.
 */
export type RevisionIdStrategy = "process" | "content";

export interface ContractDestinationPolicy {
  readonly baseUrl: string;
  readonly allowedHosts: readonly string[];
  readonly allowInsecureHttp?: boolean | undefined;
}

export interface ContractAuthConfig {
  readonly requiredScopes?: readonly string[] | undefined;
  readonly credentialProvider?: UpstreamCredentialProvider | undefined;
}

export interface ContractLimits {
  readonly timeoutMs?: number | undefined;
  readonly maxResponseBytes?: number | undefined;
  readonly maxRequestBytes?: number | undefined;
  readonly maxRedirects?: number | undefined;
}

export interface ContractRevision {
  readonly revisionId: string;
  readonly contractName: string;
  readonly tenantId: string;
  readonly sourceHash: string;
  readonly createdAt: number;
  readonly status: ContractRevisionStatus;
  readonly tools: readonly ToolDefinition[];
  readonly destinationPolicy: ContractDestinationPolicy;
  readonly authConfig?: ContractAuthConfig | undefined;
  readonly limits?: ContractLimits | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

export interface PublishContractOptions {
  readonly tenantId: string;
  readonly contractName: string;
  /** Raw OpenAPI 3.0 / 3.1 YAML or JSON string. Either source or tools must be supplied. */
  readonly source?: string | undefined;
  /** Compile OpenAPI source in strict mode. Default true. */
  readonly strict?: boolean | undefined;
  /** Pre-compiled or manual tools. Either source or tools must be supplied. */
  readonly tools?: readonly ToolDefinition[] | undefined;
  readonly destinationPolicy: ContractDestinationPolicy;
  readonly authConfig?: ContractAuthConfig | undefined;
  readonly limits?: ContractLimits | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  /** Automatically activate the candidate revision upon successful compilation and validation. Default true. */
  readonly autoActivate?: boolean | undefined;
}

export type ProxyTransportType = "http" | "stdio" | "custom";

export interface ProxyDestinationConfig {
  /** Transport mode: streamable HTTP, subprocess stdio, or custom transport. */
  readonly transport: ProxyTransportType;
  /** For HTTP: target MCP URL (e.g. http://localhost:8000/mcp). */
  readonly url?: string | undefined;
  /** For Stdio: command executable (e.g. "python", "uvx", "node"). */
  readonly command?: string | undefined;
  /** For Stdio: arguments passed to command. */
  readonly args?: readonly string[] | undefined;
  /** For Stdio: environment variables for child process. */
  readonly env?: Readonly<Record<string, string>> | undefined;
  /** For Stdio: working directory. */
  readonly cwd?: string | undefined;
  /** For HTTP: additional request headers (e.g. Authorization, X-API-Key). */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Optional custom client transport (e.g. InMemoryTransport for testing). */
  readonly customTransport?: unknown | undefined;
  /** Optional prefix added to tool names (e.g. "github_" -> "github_list_repos"). */
  readonly toolPrefix?: string | undefined;
  /**
   * Tool caching eligibility. Set to `true` to make all tools cache-eligible,
   * or provide an array of specific tool names that should be cached.
   * Default is false (mutations and default proxy calls are not cached).
   */
  readonly cacheEligible?: boolean | readonly string[] | undefined;
}

/** One tool selected into a curated bundle (ADR 0038). */
export interface BundleToolReference {
  /** Source contract name in the same tenant. Must not itself be a bundle. */
  readonly contract: string;
  /** Source tool name in the resolved source revision. */
  readonly tool: string;
  /** Pin a specific source revision; omitted resolves the active revision. */
  readonly revisionId?: string | undefined;
  /** Tool name override. Defaults to the source tool name. */
  readonly name?: string | undefined;
  /** Prefix for the visible name: `prefix__name`. */
  readonly prefix?: string | undefined;
  /** Description override. Defaults to the source tool description. */
  readonly description?: string | undefined;
  /** Output field projection override. */
  readonly projection?: FieldSelection | undefined;
  /** Cache override. Only permitted for tools whose HTTP method is read-only. */
  readonly cache?: ToolCachePolicy | undefined;
}

export interface PublishBundleOptions {
  readonly tenantId: string;
  /** Operator-supplied stable bundle id, unique per tenant. */
  readonly id: string;
  readonly tools: readonly BundleToolReference[];
  /** Maximum selected tools. Default 40. */
  readonly maxTools?: number | undefined;
  /** Activate the bundle revision on publish. Default true. */
  readonly autoActivate?: boolean | undefined;
  /** Non-executable metadata merged with the persisted bundle definition. */
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

/** Resolved bundle tool record persisted in the derived revision metadata. */
export interface BundleResolvedTool {
  readonly contract: string;
  readonly tool: string;
  readonly revisionId: string;
  readonly name: string;
  readonly prefix?: string | undefined;
  readonly description?: string | undefined;
  readonly projection?: FieldSelection | undefined;
  readonly cache?: ToolCachePolicy | undefined;
}

/** Bundle selection persisted as `metadata.bundle` on `bundle:<id>` revisions. */
export interface BundleDefinition {
  readonly bundleId: string;
  readonly tenantId: string;
  readonly maxTools: number;
  readonly tools: readonly BundleResolvedTool[];
}

export interface PublishProxyContractOptions {
  readonly tenantId: string;
  readonly contractName: string;
  readonly proxy: ProxyDestinationConfig;
  readonly destinationPolicy?: Partial<ContractDestinationPolicy> | undefined;
  readonly authConfig?: ContractAuthConfig | undefined;
  readonly limits?: ContractLimits | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  readonly autoActivate?: boolean | undefined;
}

export type GatewayAuditEventType =
  | "contract_published"
  | "contract_activated"
  | "contract_disabled"
  | "contract_rolled_back"
  | "contract_revision_rejected"
  | "proxy_connected"
  | "tenant_resolution_failed";

export interface GatewayAuditEvent {
  readonly type: GatewayAuditEventType;
  readonly timestamp: number;
  readonly tenantId: string;
  readonly contractName: string;
  readonly revisionId: string;
  readonly previousRevisionId?: string | undefined;
  readonly toolCount: number;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

export type GatewayAuditSink = (
  event: GatewayAuditEvent,
) => void | Promise<void>;

export interface DynamicGatewayOptions {
  /**
   * Inbound authorizer. In multi-tenant mode an authorizer is mandatory;
   * defaults to OperationScopeAuthorizer if omitted.
   */
  readonly authorizer?: Authorizer | undefined;
  readonly rateLimiter?: RateLimiter | undefined;
  readonly cache?: RuntimeCacheOptions | undefined;
  readonly tokenizer?: Tokenizer | undefined;
  readonly projector?: ResultProjector | undefined;
  readonly metrics?: MetricsSink | undefined;
  readonly tracer?: ToolTracer | undefined;
  readonly logger?: Logger | undefined;
  readonly auditSink?: GatewayAuditSink | undefined;
  readonly resolveHost?: HostResolver | undefined;
  readonly transport?: UpstreamTransport | undefined;
  readonly defaultTimeoutMs?: number | undefined;
  readonly onToolsChanged?: (() => void | Promise<void>) | undefined;
  readonly now?: (() => number) | undefined;
  readonly monotonicNow?: (() => number) | undefined;
  /**
   * Revision ID derivation. Defaults to `process`. Set to `content` on every
   * replica of a multi-replica deployment so replicas converge on shared
   * revision IDs and reuse each other's revision-partitioned cache entries.
   */
  readonly revisionIds?: RevisionIdStrategy | undefined;
  /**
   * Shared persistence for revision records and active pointers. Requires
   * `revisionIds: "content"` so independent labels agree on revision IDs.
   * When omitted, the registry is process-local.
   */
  readonly revisionStore?: RevisionStore | undefined;
  /**
   * Background reconciliation interval with the shared revision store, in
   * milliseconds. `0` (the default) disables polling; call `syncRevisions()`
   * manually instead. Only used when `revisionStore` is configured.
   */
  readonly revisionSyncIntervalMs?: number | undefined;
}

export type GatewayErrorCode =
  | "CONTRACT_NOT_FOUND"
  | "REVISION_NOT_FOUND"
  | "REVISION_CONFLICT"
  | "INVALID_REVISION_STATE"
  | "COMPILATION_FAILED"
  | "POLICY_VIOLATION"
  | "DESTINATION_INVALID"
  | "TENANT_MISMATCH"
  | "REVISION_STORE_INVALID"
  | "REVISION_STORE_UNAVAILABLE"
  | "BUNDLE_EMPTY"
  | "BUNDLE_TOO_LARGE"
  | "BUNDLE_SOURCE_MISSING"
  | "TOOL_NAME_COLLISION";

export class GatewayError extends Error {
  public readonly code: GatewayErrorCode;

  constructor(code: GatewayErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "GatewayError";
    this.code = code;
  }
}

export interface ToolSummary {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly annotations?: ToolAnnotations;
}

/**
 * Serializable form of a contract revision, as recorded in a shared revision
 * store. Tool handler functions and upstream `credentialProvider` instances are
 * deliberately absent: they are process-local code/secret material and must
 * never be persisted or replicated. Only discovery metadata and policy are
 * stored, so replicas can agree on revision identity, history, and activation
 * state.
 */
export interface StoredContractRevision {
  readonly revisionId: string;
  readonly tenantId: string;
  readonly contractName: string;
  readonly sourceHash: string;
  readonly createdAt: number;
  readonly status: ContractRevisionStatus;
  readonly tools: readonly ToolSummary[];
  readonly destinationPolicy: ContractDestinationPolicy;
  readonly authConfig?:
    { readonly requiredScopes?: readonly string[] | undefined } | undefined;
  readonly limits?: ContractLimits | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  /** Wall-clock time the shared registry accepted this record. */
  readonly storedAt: number;
}

/** The revision a contract should serve, as recorded in a shared store. */
export interface ActiveRevisionPointer {
  readonly tenantId: string;
  readonly contractName: string;
  readonly revisionId: string;
  readonly updatedAt: number;
}

/**
 * Structural subset of `@chainmcp/storage`'s `KeyValueStore`. Declaring it
 * locally keeps `@chainmcp/storage` an optional integration rather than a hard
 * dependency of the gateway package.
 */
export interface RevisionKeyValueStore {
  get(key: string, tenantId?: string): Promise<unknown | null>;
  set(
    key: string,
    value: unknown,
    options?: { readonly tenantId?: string | undefined },
  ): Promise<void>;
  list(options?: {
    readonly tenantId?: string | undefined;
    readonly prefix?: string | undefined;
    readonly limit?: number | undefined;
  }): Promise<Array<{ key: string; value: unknown }>>;
  delete(key: string, tenantId?: string): Promise<boolean>;
}

/**
 * Persistence boundary for contract revisions shared by several gateway
 * replicas. Implementations must store records as written and return `null`
 * for missing keys.
 */
export interface RevisionStore {
  /**
   * Record a revision. `updateLifecycle` updates only the stored status of an
   * existing identical revision; identity-bearing fields stay immutable.
   */
  putRevision(
    revision: StoredContractRevision,
    options?: { readonly updateLifecycle?: boolean | undefined },
  ): Promise<void>;
  getRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
  ): Promise<StoredContractRevision | null>;
  listRevisions(
    tenantId: string,
    contractName?: string,
  ): Promise<readonly StoredContractRevision[]>;
  getActive(
    tenantId: string,
    contractName: string,
  ): Promise<ActiveRevisionPointer | null>;
  setActive(pointer: ActiveRevisionPointer): Promise<void>;
  clearActive(tenantId: string, contractName: string): Promise<void>;
  /** Optional lifecycle hook invoked by `DynamicGateway.close()`. */
  close?(): void | Promise<void>;
}

export interface RevisionSyncOutcome {
  readonly tenantId: string;
  readonly contractName: string;
  readonly revisionId: string;
}

export interface RevisionSyncFailure {
  readonly tenantId: string;
  readonly contractName: string;
  readonly revisionId?: string | undefined;
  readonly message: string;
}

/** Result of reconciling local registry state with the shared revision store. */
export interface RevisionSyncResult {
  /** Shared revisions this replica activated because another replica had. */
  readonly activated: readonly RevisionSyncOutcome[];
  /** Contracts this replica deactivated because the shared store had none. */
  readonly deactivated: readonly RevisionSyncOutcome[];
  /** Active revisions the shared store knows but this replica never published. */
  readonly missing: readonly RevisionSyncOutcome[];
  /** Contracts that could not be reconciled, e.g. a tool-name collision. */
  readonly errors: readonly RevisionSyncFailure[];
}
