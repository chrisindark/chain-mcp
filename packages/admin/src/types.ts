import type { DiagnosticReport } from "@chainmcp/analytics";
import type {
  FieldSelection,
  Logger,
  Tokenizer,
  ToolCachePolicy,
} from "@chainmcp/core";
import type { CompileDiagnostic, HttpMethod } from "@chainmcp/compiler";
import type { UpstreamCredentialProvider } from "@chainmcp/auth";
import type { HostResolver, UpstreamTransport } from "@chainmcp/executor";
import type { StorageDriver } from "@chainmcp/storage";
import type {
  ClientSnippetDefinition,
  SnippetEnvInstruction,
} from "./snippets.js";
import type {
  DeclarativeAuthSchemeMap,
  DeclarativeDescriptorErrorCode,
  DeclarativeDescriptorIssue,
  DeclarativePolicyDescriptor,
  DeclarativeToolDescriptor,
} from "@chainmcp/declarative";
import type {
  ContractDestinationPolicy,
  ContractLimits,
  ContractRevisionStatus,
  DynamicGateway,
} from "@chainmcp/gateway";

/** HTTP prefix for every admin API route. */
export const DECLARATIVE_ADMIN_API_PREFIX = "/api/v1";

/** Default port for the self-hosted admin surface and Web Studio. */
export const DEFAULT_DECLARATIVE_ADMIN_PORT = 3341;
export const DEFAULT_STUDIO_PORT = DEFAULT_DECLARATIVE_ADMIN_PORT;

/** Default maximum request body size for descriptor submissions. */
export const MAX_DECLARATIVE_ADMIN_REQUEST_BYTES = 1_048_576;

/** Upper bound on descriptors accepted in one submission. */
export const MAX_DECLARATIVE_ADMIN_DESCRIPTORS = 1_000;

/** Minimum accepted length for an admin bearer token. */
export const MIN_DECLARATIVE_ADMIN_TOKEN_LENGTH = 16;

/**
 * One admin bearer token. Tokens are deployment-issued; the admin surface
 * never mints, stores, or returns them. `id` is a non-secret label used in
 * audit records and must be unique.
 */
export interface DeclarativeAdminToken {
  readonly id: string;
  readonly token: string;
  /** Tenants this token may administer, or `"*"` for every bound tenant. */
  readonly tenants: readonly string[] | "*";
}

/**
 * Binds the admin surface to one tenant/contract pair. The destination policy
 * and credential provider are deployment configuration, never descriptor
 * input, so a descriptor cannot widen the hosts or reach new credentials.
 */
export interface DeclarativeAdminContractBinding {
  readonly tenantId: string;
  readonly contractName: string;
  readonly destinationPolicy: ContractDestinationPolicy;
  /** Credential shape for schemes referenced by descriptors. */
  readonly authSchemes?: DeclarativeAuthSchemeMap;
  /** Secret source for referenced schemes. Secrets never enter descriptors. */
  readonly credentialProvider?: UpstreamCredentialProvider;
  readonly limits?: ContractLimits;
  /**
   * Transport for this contract's descriptor-backed tools. Overrides the
   * admin-wide `transport` so one admin can front upstreams on different
   * network paths (for example an internal fetcher plus a proxied one).
   */
  readonly transport?: UpstreamTransport;
  /** Per-contract DNS resolver override for `transport`. */
  readonly resolveHost?: HostResolver;
}

export type DeclarativeAdminAuditEventType =
  | "admin_validate"
  | "admin_preview"
  | "admin_publish"
  | "admin_curate"
  | "admin_test_tool"
  | "admin_rollback"
  | "admin_restore"
  | "admin_auth_failed"
  | "admin_request_rejected"
  | "admin_proposal_created"
  | "admin_proposal_approved"
  | "admin_proposal_rejected"
  | "admin_bundle_publish"
  | "admin_bundle_activate"
  | "admin_bundle_rollback"
  | "admin_bundle_disable"
  | "admin_bundle_proposal_created"
  | "admin_bundle_proposal_approved"
  | "admin_bundle_proposal_rejected"
  | "admin_spec_intake"
  | "admin_source_activate"
  | "admin_source_rollback"
  | "admin_bundle_export";

/**
 * Structured admin audit record. It never contains bearer tokens, descriptor
 * arguments, or upstream credentials.
 */
export interface DeclarativeAdminAuditEvent {
  readonly type: DeclarativeAdminAuditEventType;
  readonly timestamp: number;
  readonly route: string;
  readonly tokenId?: string | undefined;
  readonly tenantId?: string | undefined;
  readonly contractName?: string | undefined;
  readonly toolName?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly revisionId?: string | undefined;
  readonly gatewayRevisionId?: string | undefined;
  readonly toolCount?: number | undefined;
  readonly reason?: string | undefined;
}

export type DeclarativeAdminAuditSink = (
  event: DeclarativeAdminAuditEvent,
) => void | Promise<void>;

export interface DeclarativeAdminOptions {
  /** The live gateway that owns revisions, tenant isolation, and execution. */
  readonly gateway: DynamicGateway;
  /** At least one bearer token. Empty configuration is rejected. */
  readonly tokens: readonly DeclarativeAdminToken[];
  /** Tenant/contract pairs this surface may validate and publish. */
  readonly contracts?: readonly DeclarativeAdminContractBinding[];
  /** Body cap. Default 1 MiB; maximum 10 MiB. */
  readonly maxRequestBytes?: number;
  /**
   * Descriptor revision storage. Defaults to an in-memory store, which loses
   * history on restart. Use `FileDescriptorRevisionStore`, `StorageDescriptorRevisionStore`,
   * or a database adapter for durable revisions.
   */
  readonly repository?: DescriptorRevisionStore;
  /**
   * Storage driver from @chainmcp/storage (e.g. SqliteStorageDriver or MemoryStorageDriver)
   * used for persistent descriptor revisions and telemetry queries.
   */
  readonly storageDriver?: StorageDriver;
  /**
   * Transport for descriptor-backed tools. Defaults to the executor's fetch
   * transport. Inject one to stub upstreams instead of calling the network.
   */
  readonly transport?: UpstreamTransport;
  /**
   * DNS resolver for descriptor-backed tools. Defaults to system DNS, so
   * deployments behind a custom network or tests should inject one.
   */
  readonly resolveHost?: HostResolver;
  readonly logger?: Logger;
  readonly auditSink?: DeclarativeAdminAuditSink;
  readonly now?: () => number;
  /** Optional tokenizer used for token counting in playground and metrics. */
  readonly tokenizer?: Tokenizer | undefined;
  /** Optional config file path to synchronize with descriptor and tool curation changes. */
  readonly configPath?: string | undefined;
  /** Optional parsed config object for export snippet generation. */
  readonly configObject?: unknown | undefined;
  /** Optional server name for export snippet generation. */
  readonly serverName?: string | undefined;
  /** Optional callback invoked when a tool's enabled/curated state changes. */
  readonly onConfigSync?:
    | ((update: {
        tenantId: string;
        contractName: string;
        toolName: string;
        enabled: boolean;
      }) => Promise<void>)
    | undefined;
  /** Optional self-hosted archive generator for `GET .../bundles/{id}/export`. */
  readonly bundleExporter?: DeclarativeAdminBundleExporter | undefined;
}

export type DeclarativeAdminErrorCode =
  | "ADMIN_AUTH_REQUIRED"
  | "ADMIN_AUTH_INVALID"
  | "ADMIN_TENANT_FORBIDDEN"
  | "ADMIN_ORIGIN_FORBIDDEN"
  | "ADMIN_ROUTE_NOT_FOUND"
  | "ADMIN_METHOD_NOT_ALLOWED"
  | "ADMIN_CONTRACT_UNKNOWN"
  | "ADMIN_BUNDLE_UNKNOWN"
  | "ADMIN_BUNDLE_NOT_ACTIVE"
  | "ADMIN_BUNDLE_EXPORT_FAILED"
  | "ADMIN_BUNDLE_EXPORT_UNAVAILABLE"
  | "ADMIN_SPEC_INVALID"
  | "ADMIN_SPEC_FETCH_FAILED"
  | "ADMIN_TOOL_NOT_FOUND"
  | "ADMIN_REQUEST_INVALID"
  | "ADMIN_REQUEST_TOO_LARGE"
  | "ADMIN_MEDIA_TYPE_UNSUPPORTED"
  | "ADMIN_DESCRIPTOR_INVALID"
  | "ADMIN_PUBLISH_CONFLICT"
  | "ADMIN_PUBLISH_FAILED"
  | "ADMIN_REVISION_UNKNOWN"
  | "ADMIN_REVISION_CONFLICT"
  | "ADMIN_STORE_FAILURE"
  | "ADMIN_INTERNAL";

/**
 * Typed admin failure carrying the HTTP status the handler emits. `issues`
 * contains descriptor field locations only; descriptor input can never contain
 * credentials, so diagnostics are safe to return.
 */
export class DeclarativeAdminError extends Error {
  constructor(
    readonly code: DeclarativeAdminErrorCode,
    readonly status: number,
    message: string,
    readonly issues: readonly DeclarativeDescriptorIssue[] = [],
    /** Methods accepted by the matched route, for the 405 `Allow` header. */
    readonly allow: readonly string[] = [],
    /** Additional verbatim response fields (for example compiler diagnostics). */
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "DeclarativeAdminError";
  }
}

/** Validated descriptor identity shared by validate/preview/publish responses. */
export interface DeclarativeAdminDescriptorSummary {
  readonly index: number;
  readonly name: string;
  /** Deterministic `sha256:` revision of the descriptor document. */
  readonly revision: string;
}

export interface DeclarativeAdminParameterPreview {
  readonly name: string;
  readonly in: "path" | "query" | "header" | "cookie";
  readonly required: boolean;
}

export interface DeclarativeAdminPolicyPreview {
  readonly requiredScopes: readonly string[];
  readonly cacheTtlSeconds?: number | undefined;
  readonly maxOutputTokens?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly outputFields?: FieldSelection | undefined;
}

/** Static lowering result. Preview never performs an upstream request. */
export interface DeclarativeAdminToolPreview extends DeclarativeAdminDescriptorSummary {
  readonly description: string;
  readonly method: string;
  readonly path: string;
  readonly parameters: readonly DeclarativeAdminParameterPreview[];
  readonly body?:
    { readonly mediaType: string; readonly required: boolean } | undefined;
  readonly authentication: {
    readonly allowsAnonymous: boolean;
    readonly alternatives: readonly (readonly string[])[];
  };
  readonly policy: DeclarativeAdminPolicyPreview;
}

export interface DeclarativeAdminDescriptorDiagnostic {
  readonly index: number;
  readonly code: DeclarativeDescriptorErrorCode;
  readonly message: string;
  readonly issues: readonly DeclarativeDescriptorIssue[];
}

export interface DeclarativeAdminEvaluation {
  readonly valid: boolean;
  readonly tools: readonly DeclarativeAdminDescriptorSummary[];
  readonly diagnostics: readonly DeclarativeAdminDescriptorDiagnostic[];
}

export interface DeclarativeAdminPreview {
  readonly valid: boolean;
  readonly tools: readonly DeclarativeAdminToolPreview[];
  readonly diagnostics: readonly DeclarativeAdminDescriptorDiagnostic[];
}

export interface DeclarativeAdminDescriptorRevision {
  readonly name: string;
  readonly revision: string;
}

export interface DeclarativeAdminRevisionSummary {
  readonly revisionId: string;
  readonly tenantId: string;
  readonly contractName: string;
  readonly createdAt: number;
  readonly status: ContractRevisionStatus;
  readonly sourceHash: string;
  readonly toolCount: number;
  readonly toolNames: readonly string[];
  readonly descriptors: readonly DeclarativeAdminDescriptorRevision[];
}
export interface DeclarativeAdminPublishedRevision extends DeclarativeAdminStoredRevisionSummary {
  readonly sourceHash: string;
  readonly baseUrl: string;
  readonly allowedHosts: readonly string[];
}

/** Version written into a file-backed descriptor store. */
export const DESCRIPTOR_STORE_VERSION = 1 as const;

/** Revisions retained per tenant/contract in the built-in stores. */
export const MAX_STORED_DESCRIPTOR_REVISIONS = 100;

/** Default byte ceiling for a serialized descriptor store. */
export const MAX_DESCRIPTOR_STORE_BYTES = 10 * 1_048_576;

export type StoredDescriptorRevisionStatus =
  | "candidate"
  | "active"
  | "superseded"
  | "failed"
  | "draft"
  | "proposal"
  | "rejected";

/**
 * One persisted descriptor revision. Records are immutable once written by the
 * store except for their status and gateway revision binding.
 */
export interface StoredDescriptorRevision {
  /** Admin revision id (`dset_…`), independent of the gateway revision id. */
  readonly revisionId: string;
  readonly tenantId: string;
  readonly contractName: string;
  readonly createdAt: number;
  readonly status: StoredDescriptorRevisionStatus;
  /** SHA-256 over the ordered `name:revision` list. */
  readonly toolsetHash: string;
  /** Validated descriptor documents, exactly as submitted. */
  readonly descriptors: readonly DeclarativeToolDescriptor[];
  readonly toolRevisions: readonly DeclarativeAdminDescriptorRevision[];
  /** Gateway revision that served this set, once published. */
  readonly gatewayRevisionId?: string | undefined;
  /** Non-secret admin token id that published the set. */
  readonly publishedBy?: string | undefined;
  /** Admin revision this record restores, for rollback history. */
  readonly rollbackOf?: string | undefined;
  /** Agent or user identity that proposed this revision. */
  readonly proposedBy?: string | undefined;
  /** Summary or rationale for the proposed changes. */
  readonly proposalReason?: string | undefined;
  /** Estimated context token savings per tool invocation. */
  readonly estimatedTokenSavings?: number | undefined;
  /** Operator identity that reviewed (approved or rejected) this proposal. */
  readonly reviewedBy?: string | undefined;
  /** Timestamp when the review took place. */
  readonly reviewedAt?: number | undefined;
  /** Operator comment or rejection reason. */
  readonly reviewComment?: string | undefined;
}

/**
 * Durable storage boundary for descriptor revisions. Implementations must
 * serialize mutations and keep tenants isolated by `(tenantId, contractName)`.
 * The built-in file store is a single-writer implementation; deployments that
 * need concurrency should provide an adapter over their database.
 */
export interface DescriptorRevisionStore {
  /** Stable adapter name for diagnostics. */
  readonly kind: string;
  listRevisions(
    tenantId: string,
    contractName: string,
  ): Promise<readonly StoredDescriptorRevision[]>;
  getRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
  ): Promise<StoredDescriptorRevision | undefined>;
  getActive(
    tenantId: string,
    contractName: string,
  ): Promise<StoredDescriptorRevision | undefined>;
  /** Appends a `candidate` or `proposal` record. Rejects duplicate ids and store limits. */
  createRevision(record: StoredDescriptorRevision): Promise<void>;
  /** Marks a candidate active and supersedes the previous active record. */
  activateRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
    gatewayRevisionId: string,
  ): Promise<void>;
  /** Binds a new gateway revision to an already-active record (restore). */
  recordGatewayRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
    gatewayRevisionId: string,
  ): Promise<void>;
  /** Marks a candidate failed after a publication error. */
  failRevision(
    tenantId: string,
    contractName: string,
    revisionId: string,
  ): Promise<void>;
  /** Lists pending proposals (draft or proposal status) for a tenant/contract. */
  listProposals(
    tenantId: string,
    contractName?: string,
  ): Promise<readonly StoredDescriptorRevision[]>;
  /** Atomically activates a pending proposal and supersedes the previous active revision. */
  approveProposal(
    tenantId: string,
    contractName: string,
    revisionId: string,
    gatewayRevisionId: string,
    reviewedBy: string,
    comment?: string,
  ): Promise<StoredDescriptorRevision>;
  /** Rejects a pending proposal without modifying active runtime gateway state. */
  rejectProposal(
    tenantId: string,
    contractName: string,
    revisionId: string,
    reviewedBy: string,
    reason?: string,
  ): Promise<StoredDescriptorRevision>;
}

export type DescriptorStoreErrorCode =
  | "STORE_IO"
  | "STORE_CORRUPT"
  | "STORE_TOO_LARGE"
  | "STORE_DUPLICATE"
  | "STORE_STATE_INVALID"
  | "STORE_LIMIT_EXCEEDED"
  | "STORE_NOT_FOUND";

/** Typed store failure. Messages never contain descriptor contents or secrets. */
export class DescriptorStoreError extends Error {
  constructor(
    readonly code: DescriptorStoreErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "DescriptorStoreError";
  }
}

/** Public projection of a stored revision. */
export interface DeclarativeAdminStoredRevisionSummary {
  readonly revisionId: string;
  readonly tenantId: string;
  readonly contractName: string;
  readonly createdAt: number;
  readonly status: StoredDescriptorRevisionStatus;
  readonly toolsetHash: string;
  readonly toolCount: number;
  readonly toolNames: readonly string[];
  readonly descriptors: readonly DeclarativeAdminDescriptorRevision[];
  readonly gatewayRevisionId?: string | undefined;
  readonly publishedBy?: string | undefined;
  readonly rollbackOf?: string | undefined;
  readonly proposedBy?: string | undefined;
  readonly proposalReason?: string | undefined;
  readonly estimatedTokenSavings?: number | undefined;
  readonly reviewedBy?: string | undefined;
  readonly reviewedAt?: number | undefined;
  readonly reviewComment?: string | undefined;
}

export interface ProposalToolChanges {
  enabled?: { before: boolean; after: boolean } | undefined;
  description?: { before?: string; after?: string } | undefined;
  projection?:
    | {
        before?: FieldSelection | undefined;
        after?: FieldSelection | undefined;
      }
    | undefined;
  cache?:
    | {
        before?: { ttlSeconds?: number } | undefined;
        after?: { ttlSeconds?: number } | undefined;
      }
    | undefined;
  source?: { before?: string; after?: string } | undefined;
}

export interface ProposalToolDiff {
  readonly toolName: string;
  readonly changeType: "added" | "removed" | "modified" | "unchanged";
  readonly changes: ProposalToolChanges;
  readonly estimatedTokensSavedPerCall?: number | undefined;
}

export interface ProposalDiffReport {
  readonly proposalRevisionId: string;
  readonly activeRevisionId?: string | undefined;
  readonly tenantId: string;
  readonly contractName: string;
  readonly totalTools: number;
  readonly changedToolsCount: number;
  readonly estimatedTotalTokensSavedPerCall: number;
  readonly toolDiffs: readonly ProposalToolDiff[];
}

/** One compiled tool summary returned and stored by spec intake (ADR 0038). */
export interface DeclarativeAdminSpecToolSummary {
  readonly name: string;
  readonly description: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly readOnly: boolean;
  readonly deprecated: boolean;
  readonly requiredScopes: readonly string[];
}

export type DeclarativeAdminSpecSourceKind = "upload" | "content" | "url";

/** Outcome of compiling and recording an OpenAPI spec through intake. */
export interface DeclarativeAdminSpecIntakeResult {
  readonly ok: true;
  readonly tenantId: string;
  readonly contractName: string;
  /** Gateway revision id of the recorded revision. */
  readonly revisionId: string;
  readonly gatewayRevisionId: string;
  readonly status: "draft" | "active";
  readonly source: {
    readonly kind: DeclarativeAdminSpecSourceKind;
    readonly url?: string | undefined;
  };
  readonly sourceHash: string;
  readonly contractRevision: string;
  readonly toolCount: number;
  readonly tools: readonly DeclarativeAdminSpecToolSummary[];
  readonly diagnostics: readonly CompileDiagnostic[];
  readonly destination: {
    readonly baseUrl: string;
    readonly allowedHosts: readonly string[];
  };
}

export interface DeclarativeAdminSourceRevisionSummary {
  readonly revisionId: string;
  readonly createdAt: number;
  readonly status: ContractRevisionStatus;
  readonly active: boolean;
  readonly sourceKind: DeclarativeAdminSpecSourceKind;
  readonly specUrl?: string | undefined;
  readonly strict: boolean;
  readonly sourceHash: string;
  readonly contractRevision: string;
  readonly toolCount: number;
}

export interface DeclarativeAdminSourceSummary {
  readonly tenantId: string;
  readonly contractName: string;
  readonly destination: {
    readonly baseUrl: string;
    readonly allowedHosts: readonly string[];
    readonly allowInsecureHttp?: boolean | undefined;
  };
  readonly limits?: {
    readonly timeoutMs?: number | undefined;
    readonly maxResponseBytes?: number | undefined;
    readonly maxRequestBytes?: number | undefined;
    readonly maxRedirects?: number | undefined;
  };
  readonly activeRevisionId?: string | undefined;
  readonly latestRevisionId?: string | undefined;
  readonly updatedAt: number;
  readonly persisted: boolean;
  readonly revisions: readonly DeclarativeAdminSourceRevisionSummary[];
}

export interface DeclarativeAdminSourceDetail extends DeclarativeAdminSourceSummary {
  readonly selectedRevisionId?: string | undefined;
  readonly tools: readonly DeclarativeAdminToolSummary[];
}

/** One selected tool in a curated bundle (ADR 0038). */
export interface DeclarativeAdminBundleToolSummary {
  readonly name: string;
  readonly description: string;
  readonly sourceContract: string;
  readonly sourceTool: string;
  readonly sourceRevisionId: string;
  readonly requiredScopes: readonly string[];
  readonly prefix?: string | undefined;
  readonly nameOverride?: string | undefined;
  readonly descriptionOverride?: string | undefined;
  readonly sourceDescription?: string | undefined;
  readonly projection?: FieldSelection | undefined;
  readonly cache?: ToolCachePolicy | undefined;
  readonly activeSourceRevisionId?: string | undefined;
  readonly latestSourceRevisionId?: string | undefined;
  readonly sourceOutdated?: boolean | undefined;
}

export interface DeclarativeAdminBundleDefinitionTool {
  readonly contract: string;
  readonly tool: string;
  readonly revisionId: string;
  readonly name?: string | undefined;
  readonly prefix?: string | undefined;
  readonly description?: string | undefined;
  readonly projection?: FieldSelection | undefined;
  readonly cache?: ToolCachePolicy | undefined;
}

export interface DeclarativeAdminBundleDefinition {
  readonly maxTools: number;
  readonly tools: readonly DeclarativeAdminBundleDefinitionTool[];
}

export interface DeclarativeAdminBundleRevisionSummary {
  readonly revisionId: string;
  readonly createdAt: number;
  readonly status: ContractRevisionStatus;
  readonly toolCount: number;
  readonly toolNames: readonly string[];
  readonly sourceRevisionIds: readonly string[];
  readonly maxTools: number;
  readonly definition: DeclarativeAdminBundleDefinition;
  readonly destination: {
    readonly baseUrl: string;
    readonly allowedHosts: readonly string[];
  };
  readonly requiredScopes: readonly string[];
  readonly proposedBy?: string | undefined;
  readonly proposalReason?: string | undefined;
  readonly estimatedTokenSavings?: number | undefined;
}

export type DeclarativeAdminBundleStatus =
  "draft" | "proposal" | "active" | "disabled" | "rejected";

export interface DeclarativeAdminBundleSummary {
  readonly id: string;
  readonly tenantId: string;
  readonly contractName: string;
  readonly status: DeclarativeAdminBundleStatus;
  readonly activeRevisionId?: string | undefined;
  readonly latestRevisionId: string;
  readonly maxTools: number;
  readonly definition: DeclarativeAdminBundleDefinition;
  readonly toolCount: number;
  readonly tools: readonly DeclarativeAdminBundleToolSummary[];
  readonly destination: {
    readonly baseUrl: string;
    readonly allowedHosts: readonly string[];
  };
  readonly requiredScopes: readonly string[];
}

export interface DeclarativeAdminBundleConnection {
  readonly ok: true;
  readonly tenantId: string;
  readonly bundleId: string;
  readonly contractName: string;
  readonly status: DeclarativeAdminBundleStatus;
  readonly ready: boolean;
  readonly activeRevisionId?: string | undefined;
  readonly latestRevisionId: string;
  readonly toolCount: number;
  readonly toolNames: readonly string[];
  readonly mcp: {
    readonly url: string;
    readonly path: string;
    readonly transport: "http" | "sse";
    readonly auth: {
      readonly type: "bearer";
      readonly header: "Authorization";
      readonly envVar: "CHAINMCP_TOKEN";
      readonly note: string;
    };
    readonly test: {
      readonly method: "POST";
      readonly path: string;
    };
  };
  readonly snippets: {
    readonly claudeDesktop: ClientSnippetDefinition;
    readonly cursor: ClientSnippetDefinition;
    readonly claudeCode: ClientSnippetDefinition;
  };
  readonly envInstructions: readonly SnippetEnvInstruction[];
  readonly eject: {
    readonly command: string;
    readonly note: string;
  };
  readonly export: {
    readonly path: string;
    readonly downloadUrl: string;
    readonly defaultTransport: "http";
    readonly availableTransports: readonly ("http" | "stdio")[];
    readonly note: string;
  };
  readonly selfHosted: {
    readonly baseUrlPlaceholder: string;
    readonly envVar: "CHAINMCP_TOKEN";
    readonly note: string;
    readonly snippets: {
      readonly claudeDesktop: ClientSnippetDefinition;
      readonly cursor: ClientSnippetDefinition;
      readonly claudeCode: ClientSnippetDefinition;
    };
  };
  readonly notice?: string | undefined;
}

export interface DeclarativeAdminBundleExportSource {
  readonly contractName: string;
  readonly revisionId: string;
  readonly specContent: string;
  readonly strict: boolean;
  readonly destinationPolicy: {
    readonly baseUrl: string;
    readonly allowedHosts: readonly string[];
    readonly allowInsecureHttp?: boolean | undefined;
  };
}

export interface DeclarativeAdminBundleExportInput {
  readonly tenantId: string;
  readonly bundleId: string;
  readonly bundleRevisionId: string;
  readonly contractName: string;
  readonly definition: DeclarativeAdminBundleDefinition;
  readonly destinationPolicy: {
    readonly baseUrl: string;
    readonly allowedHosts: readonly string[];
    readonly allowInsecureHttp?: boolean | undefined;
  };
  readonly requiredScopes: readonly string[];
  readonly toolNames: readonly string[];
  readonly sources: readonly DeclarativeAdminBundleExportSource[];
  readonly transport: "http" | "stdio";
  readonly origin?: string | undefined;
}

export interface DeclarativeAdminBundleExportResult {
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly contentType?: string | undefined;
  readonly files?: readonly string[] | undefined;
}

export type DeclarativeAdminBundleExporter = (
  input: DeclarativeAdminBundleExportInput,
) => Promise<DeclarativeAdminBundleExportResult>;

export interface DeclarativeAdminMcpTestResult {
  readonly ok: true;
  readonly tenantId: string;
  readonly bundleId: string;
  readonly transport: "http";
  readonly toolCount: number;
  readonly toolNames: readonly string[];
  readonly previewToolNames: readonly string[];
  readonly matchesPreview: boolean;
}

export interface DeclarativeAdminBundleDetail extends DeclarativeAdminBundleSummary {
  readonly revisions: readonly DeclarativeAdminBundleRevisionSummary[];
  readonly proposals: readonly DeclarativeAdminBundleRevisionSummary[];
}

export interface DeclarativeAdminBundleProposalSummary {
  readonly revisionId: string;
  readonly bundleId: string;
  readonly tenantId: string;
  readonly contractName: string;
  readonly createdAt: number;
  readonly status: ContractRevisionStatus;
  readonly proposedBy: string;
  readonly proposalReason?: string | undefined;
  readonly estimatedTokenSavings?: number | undefined;
  readonly toolCount: number;
  readonly toolNames: readonly string[];
  readonly sourceRevisionIds: readonly string[];
  readonly destination: {
    readonly baseUrl: string;
    readonly allowedHosts: readonly string[];
  };
  readonly requiredScopes: readonly string[];
}

export interface DeclarativeAdminBundlePreviewTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
  readonly sourceContract: string;
  readonly sourceTool: string;
  readonly sourceRevisionId: string;
  readonly requiredScopes: readonly string[];
  readonly projection?: unknown;
  readonly cache?: unknown;
}

export interface DeclarativeAdminBundlePreview {
  readonly ok: true;
  readonly tenantId: string;
  readonly id: string;
  readonly contractName: string;
  readonly maxTools: number;
  readonly toolCount: number;
  readonly tools: readonly DeclarativeAdminBundlePreviewTool[];
  readonly destination: {
    readonly baseUrl: string;
    readonly allowedHosts: readonly string[];
  };
  readonly requiredScopes: readonly string[];
  readonly sourceRevisionIds: readonly string[];
  readonly estimatedDeclarationTokens: number;
  readonly tokenizerId: string;
}

export interface DeclarativeAdminRestoreEntry {
  readonly tenantId: string;
  readonly contractName: string;
  readonly revisionId: string;
  readonly gatewayRevisionId: string;
}

export interface DeclarativeAdminRestoreSkip {
  readonly tenantId: string;
  readonly contractName: string;
  readonly revisionId: string;
  readonly reason:
    "already_active" | "descriptors_invalid" | "already_materialized";
}

export interface DeclarativeAdminRestoreFailure {
  readonly tenantId: string;
  readonly contractName: string;
  readonly revisionId: string;
  readonly reason: string;
}

/** Result of restoring persisted active revisions into the gateway. */
export interface DeclarativeAdminRestoreResult {
  readonly restored: readonly DeclarativeAdminRestoreEntry[];
  readonly skipped: readonly DeclarativeAdminRestoreSkip[];
  readonly failures: readonly DeclarativeAdminRestoreFailure[];
}

/** Active tool listing for the bound contract, scoped to its tenant. */
export interface DeclarativeAdminToolSummary {
  readonly name: string;
  readonly description: string;
  readonly contractRevision: string;
  readonly requiredScopes: readonly string[];
  readonly inputSchema?: unknown | undefined;
  readonly enabled?: boolean | undefined;
  readonly method?: string | undefined;
  readonly path?: string | undefined;
}

/** The request field's declared policy is echoed back for UI display. */
export function descriptorPolicyPreview(
  policy: DeclarativePolicyDescriptor | undefined,
): DeclarativeAdminPolicyPreview {
  if (policy === undefined) return { requiredScopes: [] };
  return {
    requiredScopes: [...(policy.requiredScopes ?? [])],
    ...(policy.cacheTtlSeconds === undefined
      ? {}
      : { cacheTtlSeconds: policy.cacheTtlSeconds }),
    ...(policy.maxOutputTokens === undefined
      ? {}
      : { maxOutputTokens: policy.maxOutputTokens }),
    ...(policy.timeoutMs === undefined ? {} : { timeoutMs: policy.timeoutMs }),
    ...(policy.outputFields === undefined
      ? {}
      : { outputFields: policy.outputFields }),
  };
}

export interface DeclarativeAdminToolTestRequest {
  readonly arguments?: Record<string, unknown> | undefined;
  readonly projection?: FieldSelection | undefined;
}

export interface DeclarativeAdminToolTestMetrics {
  readonly rawTokens: number;
  readonly projectedTokens: number;
  readonly savedTokens: number;
  readonly percentSavings: number;
  readonly tokenizerId: string;
}

export interface DeclarativeAdminToolTestResult {
  readonly ok: boolean;
  readonly toolName: string;
  readonly executionTimeMs: number;
  readonly raw?: unknown;
  readonly projected?: unknown;
  readonly metrics?: DeclarativeAdminToolTestMetrics;
  readonly error?: {
    readonly code: string;
    readonly message: string;
  };
}

export interface TelemetryMetricsSummary {
  readonly totalRequests: number;
  readonly totalErrors: number;
  readonly errorRate: number;
  readonly totalCached: number;
  readonly cacheHitRatio: number;
  readonly totalTokens: number;
  readonly avgTokensPerRequest: number;
  readonly p50DurationMs: number;
  readonly p95DurationMs: number;
  readonly p99DurationMs: number;
  readonly avgDurationMs: number;
}

export interface TelemetryToolMetrics {
  readonly toolName: string;
  readonly requests: number;
  readonly errors: number;
  readonly cached: number;
  readonly tokens: number;
  readonly avgDurationMs: number;
}

export interface TelemetryTimeBucket {
  readonly bucketStart: number;
  readonly bucketEnd: number;
  readonly requests: number;
  readonly errors: number;
  readonly cached: number;
  readonly tokens: number;
}

export interface TelemetryMetricsResponse {
  readonly ok: boolean;
  readonly window: {
    readonly since: number;
    readonly until: number;
  };
  readonly summary: TelemetryMetricsSummary;
  readonly byTool: readonly TelemetryToolMetrics[];
  readonly timeSeries: readonly TelemetryTimeBucket[];
}

export interface DeclarativeAdminBundleMetricsResponse {
  readonly ok: true;
  readonly tenantId: string;
  readonly bundleId: string;
  readonly contractName: string;
  readonly revisionId: string | "all" | null;
  readonly activeRevisionId?: string | undefined;
  readonly window: {
    readonly since: number;
    readonly until: number;
  };
  readonly summary: TelemetryMetricsSummary;
  readonly byTool: readonly TelemetryToolMetrics[];
  readonly timeSeries: readonly TelemetryTimeBucket[];
  readonly unusedTools: readonly string[];
  readonly lastUsedByTool: Readonly<Record<string, number>>;
}

export interface DeclarativeAdminBundleToolComparison {
  readonly toolName: string;
  readonly from: TelemetryToolMetrics | null;
  readonly to: TelemetryToolMetrics | null;
  readonly delta: {
    readonly requests: number;
    readonly errors: number;
    readonly tokens: number;
    readonly avgDurationMs: number;
  };
}

export interface DeclarativeAdminBundleCompareResponse {
  readonly ok: true;
  readonly tenantId: string;
  readonly bundleId: string;
  readonly contractName: string;
  readonly fromRevisionId: string;
  readonly toRevisionId: string;
  readonly window: {
    readonly since: number;
    readonly until: number;
  };
  readonly from: {
    readonly revisionId: string;
    readonly toolCount: number;
    readonly summary: TelemetryMetricsSummary;
  };
  readonly to: {
    readonly revisionId: string;
    readonly toolCount: number;
    readonly summary: TelemetryMetricsSummary;
  };
  readonly delta: {
    readonly requests: number;
    readonly errors: number;
    readonly errorRate: number;
    readonly cached: number;
    readonly cacheHitRatio: number;
    readonly totalTokens: number;
    readonly avgTokensPerRequest: number;
    readonly avgDurationMs: number;
    readonly p95DurationMs: number;
  };
  readonly byTool: readonly DeclarativeAdminBundleToolComparison[];
}

export interface DeclarativeAdminBundleSuggestion {
  readonly id: string;
  readonly kind:
    | "remove_unused_tool"
    | "configure_projection"
    | "configure_cache"
    | "configure_timeout"
    | "review_errors";
  readonly severity: "info" | "warning" | "critical";
  readonly toolName: string;
  readonly title: string;
  readonly message: string;
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly apply?:
    | { readonly action: "remove_tool" }
    | {
        readonly action: "set_projection";
        readonly projection: FieldSelection;
      }
    | { readonly action: "set_cache"; readonly ttlSeconds: number }
    | { readonly action: "set_timeout"; readonly timeoutMs: number }
    | undefined;
}

export interface DeclarativeAdminBundleInsightsResponse {
  readonly ok: true;
  readonly tenantId: string;
  readonly bundleId: string;
  readonly contractName: string;
  readonly revisionId: string;
  readonly window: {
    readonly since: number;
    readonly until: number;
  };
  readonly toolCount: number;
  readonly metrics: {
    readonly summary: TelemetryMetricsSummary;
    readonly byTool: readonly TelemetryToolMetrics[];
    readonly timeSeries: readonly TelemetryTimeBucket[];
  };
  readonly unusedTools: readonly string[];
  readonly diagnostics: DiagnosticReport;
  readonly suggestions: readonly DeclarativeAdminBundleSuggestion[];
  readonly baseDefinition: DeclarativeAdminBundleDefinition;
  readonly candidateDefinition: DeclarativeAdminBundleDefinition;
  readonly candidatePreview: DeclarativeAdminBundlePreview;
  readonly diff: ProposalDiffReport;
}

export interface TelemetryEventResponse {
  readonly id: string;
  readonly timestamp: number;
  readonly tenantId?: string | undefined;
  readonly toolName?: string | undefined;
  readonly contractName?: string | undefined;
  readonly contractRevision?: string | undefined;
  readonly bundleId?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly isError?: boolean | undefined;
  readonly errorCode?: string | undefined;
  readonly cached?: boolean | undefined;
  readonly tokenCount?: number | undefined;
  readonly traceId?: string | undefined;
  readonly spanId?: string | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
}

export type {
  ClientSnippetDefinition,
  ClientSnippetsResponse,
  GenerateSnippetsOptions,
  SnippetEnvInstruction,
} from "./snippets.js";
