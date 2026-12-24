# API Reference: @chainmcp/gateway

## `@chainmcp/gateway`

The `@chainmcp/gateway` package implements the multi-tenant dynamic gateway, versioned contract registry, atomic revision activation, and rollback capabilities.

### Interfaces and Types

```ts
export type ContractRevisionStatus =
  | "candidate"
  | "active"
  | "disabled"
  | "superseded"
  | "rolled_back"
  | "rejected";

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
  readonly source?: string | undefined;
  /** Compile OpenAPI source in strict mode. Default true. */
  readonly strict?: boolean | undefined;
  readonly tools?: readonly ToolDefinition[] | undefined;
  readonly destinationPolicy: ContractDestinationPolicy;
  readonly authConfig?: ContractAuthConfig | undefined;
  readonly limits?: ContractLimits | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  readonly autoActivate?: boolean | undefined;
}

export type ProxyTransportType = "stdio" | "http" | "custom";

export interface ProxyDestinationConfig {
  readonly transport: ProxyTransportType;
  readonly url?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly command?: string | undefined;
  readonly args?: readonly string[] | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly cwd?: string | undefined;
  readonly customTransport?: unknown | undefined;
  readonly toolPrefix?: string | undefined;
  readonly cacheEligible?: boolean | readonly string[] | undefined;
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

export interface ToolSummary {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly annotations?: ToolAnnotations;
}

/** Serializable revision record; never contains handlers or credentials. */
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
  readonly storedAt: number;
}

export interface ActiveRevisionPointer {
  readonly tenantId: string;
  readonly contractName: string;
  readonly revisionId: string;
  readonly updatedAt: number;
}

export interface RevisionStore {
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
  close?(): void | Promise<void>;
}

export interface RevisionSyncResult {
  readonly activated: ReadonlyArray<RevisionSyncOutcome>;
  readonly deactivated: ReadonlyArray<RevisionSyncOutcome>;
  readonly missing: ReadonlyArray<RevisionSyncOutcome>;
  readonly errors: ReadonlyArray<RevisionSyncFailure>;
}

export interface DynamicGatewayOptions {
  readonly authorizer?: Authorizer | undefined;
  readonly rateLimiter?: RateLimiter | undefined;
  readonly cache?: RuntimeCacheOptions | undefined;
  readonly tokenizer?: Tokenizer | undefined;
  readonly projector?: ResultProjector | undefined;
  readonly metrics?: MetricsSink | undefined;
  readonly logger?: Logger | undefined;
  readonly auditSink?: GatewayAuditSink | undefined;
  readonly resolveHost?: HostResolver | undefined;
  readonly transport?: UpstreamTransport | undefined;
  readonly defaultTimeoutMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly monotonicNow?: (() => number) | undefined;
  readonly revisionIds?: "process" | "content" | undefined;
  readonly revisionStore?: RevisionStore | undefined;
  readonly revisionSyncIntervalMs?: number | undefined;
}
```

### Curated bundles (ADR 0038)

`publishBundle({ tenantId, id, tools, maxTools?, autoActivate?, metadata? })` resolves a
selection of `{ contract, tool, revisionId?, name?, prefix?, description?,
projection?, cache? }` references across contracts of one tenant and publishes
the derived contract `bundle:<id>`. Bundle tools delegate to the source
revision's handlers; the resolved selection and pinned source revision IDs are
stored in `metadata.bundle` (`BundleDefinition`), merged with any caller
`metadata` (for example `metadata.proposal` for admin HITL proposals). The
`BundleResolvedTool` definition records `projection`/`cache` overrides so the
bundle content hash and ejection are reproducible. The source destination
allowlists are intersected, required scopes are unioned, and limits take the
tightest value. Publishing fails closed with `BUNDLE_EMPTY`, `BUNDLE_TOO_LARGE`,
`BUNDLE_SOURCE_MISSING`, `TOOL_NAME_COLLISION`, `DESTINATION_INVALID`, or
`POLICY_VIOLATION` (nested bundle, cache override on a tool that is not
provably read-only). Bundle revisions use the same activate, disable, rollback,
audit and shared `RevisionStore` paths as ordinary contracts.

### Classes and Functions

```ts
export class ContractRegistry {
  createRevision(options: CreateRevisionOptions): ContractRevision;
  activateRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
  ): ActivationResult;
  disableRevision(
    tenantId: string,
    contractName: string,
    revisionId?: string,
  ): ContractRevision;
  rollbackRevision(
    tenantId: string,
    contractName: string,
    targetRevisionId: string,
  ): RollbackResult;
  getActiveRevision(
    tenantId: string,
    contractName: string,
  ): ContractRevision | undefined;
  getRevision(revisionId: string): ContractRevision | undefined;
  listRevisions(
    tenantId: string,
    contractName?: string,
  ): readonly ContractRevision[];
  listActiveRevisions(tenantId?: string): readonly ContractRevision[];
  listContracts(): ReadonlyArray<{
    tenantId: string;
    contractName: string;
  }>;
}

export class KeyValueRevisionStore implements RevisionStore {
  constructor(options: KeyValueRevisionStoreOptions);
}

export function activateStoredRevision(
  store: RevisionStore,
  options: StoredRevisionTransitionOptions,
): Promise<StoredRevisionTransitionResult>;

export function rollbackStoredRevision(
  store: RevisionStore,
  options: StoredRevisionTransitionOptions,
): Promise<StoredRevisionTransitionResult>;

export function disableStoredRevision(
  store: RevisionStore,
  options: StoredRevisionDisableOptions,
): Promise<StoredRevisionTransitionResult>;

export const BUNDLE_CONTRACT_PREFIX: "bundle:";
export const DEFAULT_BUNDLE_MAX_TOOLS: 40;
export function bundleContractName(bundleId: string): string;
export function isBundleContractName(contractName: string): boolean;
export function readBundleDefinition(
  revision: Pick<ContractRevision, "metadata">,
): BundleDefinition | undefined;
export function resolveBundleSelection(
  registry: ContractRegistry,
  options: PublishBundleOptions,
): ResolvedBundleSelection;

export class DynamicGateway implements ToolRuntime {
  readonly tenantMode: "multi-tenant";
  constructor(options?: DynamicGatewayOptions);
  getRegistry(): ContractRegistry;
  publishContract(options: PublishContractOptions): Promise<ContractRevision>;
  publishBundle(options: PublishBundleOptions): Promise<ContractRevision>;
  publishProxyContract(
    options: PublishProxyContractOptions,
  ): Promise<ContractRevision>;
  activateRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
  ): Promise<ContractRevision>;
  disableContract(
    tenantId: string,
    contractName: string,
  ): Promise<ContractRevision>;
  rollbackContract(
    tenantId: string,
    contractName: string,
    targetRevisionId: string,
  ): Promise<ContractRevision>;
  syncRevisions(): Promise<RevisionSyncResult>;
  listTools(context?: ToolContext): ReadonlyArray<ToolSummary>;
  callTool(
    name: string,
    input: unknown,
    context: ToolContext | ToolContextFactory,
  ): Promise<unknown>;
  invalidateCachedResult?(
    name: string,
    input: unknown,
    context: ToolContext,
  ): Promise<void>;
  register(tool: ToolDefinition): void;
  registerSource(source: ToolSource): Promise<void>;
  close(): Promise<void>;
}

export class McpProxyAdapter implements ToolSource {
  readonly tenantId: string;
  readonly contractName: string;
  readonly proxyConfig: ProxyDestinationConfig;
  constructor(options: McpProxyAdapterOptions);
  connect(): Promise<void>;
  getTools(): readonly ToolDefinition[];
  close(): Promise<void>;
}

export function generateTraceparent(context?: ToolContext): string;

export function unwrapCallToolResult(result: CallToolResult): unknown;

export function createGatewayServer(
  gateway: DynamicGateway,
  options: GatewayServerOptions,
): McpServer;

export function connectGatewayServer(
  gateway: DynamicGateway,
  transport: Transport,
  options: GatewayServerOptions,
): Promise<ConnectedMcpServer>;
```
