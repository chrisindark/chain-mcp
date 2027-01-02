import type { DeclarativeAdminBundleDefinition } from "@chainmcp/admin";
import type { CompileDiagnostic } from "@chainmcp/compiler";

export interface AuthenticatedUser {
  readonly id: string;
  readonly email?: string | undefined;
}

export type TenantRole = "owner" | "admin" | "member";

export interface TenantRecord {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
  readonly role: TenantRole;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type InviteRole = "admin" | "member";

export interface TenantMemberRecord {
  readonly id: number;
  readonly tenantId: number;
  readonly userId: string;
  readonly email?: string | undefined;
  readonly role: TenantRole;
  readonly createdAt: string;
}

export interface TenantInviteRecord {
  readonly id: number;
  readonly tenantId: number;
  readonly email: string;
  readonly role: InviteRole;
  readonly invitedBy: string;
  readonly expiresAt: string;
  readonly acceptedAt?: string | undefined;
  readonly revokedAt?: string | undefined;
  readonly createdAt: string;
}

export interface CompiledToolSummary {
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly description: string;
  readonly requiredScopes: readonly string[];
}

export interface ContractRecord {
  readonly id: number;
  readonly tenantId: number;
  readonly name: string;
  readonly description?: string | undefined;
  readonly baseUrl: string;
  readonly allowedHosts: readonly string[];
  readonly allowInsecureHttp: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly latestRevision?: ContractRevisionRecord | undefined;
}

export interface ContractRevisionRecord {
  readonly id: number;
  readonly contractId: number;
  readonly revisionHash: string;
  readonly specContent: string;
  readonly sourceKind: "upload" | "paste" | "url";
  readonly strict: boolean;
  readonly toolCount: number;
  readonly toolsSummary: readonly CompiledToolSummary[];
  readonly diagnostics: readonly CompileDiagnostic[];
  readonly createdAt: string;
}

export interface BundleRecord {
  readonly id: number;
  readonly tenantId: number;
  readonly slug: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly maxTools: number;
  readonly transport: "http" | "stdio";
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly latestRevision?: BundleRevisionRecord | undefined;
}

export interface BundleRevisionRecord {
  readonly id: number;
  readonly bundleId: number;
  readonly revisionHash: string;
  readonly definition: DeclarativeAdminBundleDefinition;
  readonly toolCount: number;
  readonly requiredScopes: readonly string[];
  readonly createdAt: string;
}

export interface AuditEventInput {
  readonly userId: string;
  readonly tenantId?: number | undefined;
  readonly method: string;
  readonly path: string;
  readonly statusCode: number;
  readonly requestId?: string | undefined;
  readonly correlationId?: string | undefined;
}

export interface ApiConfig {
  readonly supabaseUrl?: string | undefined;
  readonly supabaseJwksUri?: string | undefined;
  readonly supabaseJwtIssuer?: string | undefined;
  readonly supabaseJwtAudience: string;
  readonly databaseUrl?: string | undefined;
  readonly redisUrl?: string | undefined;
  readonly databaseSsl?: boolean | undefined;
  readonly databaseSslRejectUnauthorized: boolean;
  readonly databaseSslRootCert?: string | undefined;
  readonly databasePoolMax: number;
  readonly databaseConnectionTimeoutMs: number;
  readonly databaseIdleTimeoutMs: number;
  readonly allowedOrigins: readonly string[];
  readonly trustProxy: boolean;
  readonly generatorVersion?: string | undefined;
  readonly maxBodyBytes: number;
  readonly enableApiDocs: boolean;
  readonly projectName: string;
  readonly version: string;
  readonly appDbRole: string;
}

export interface ApiRepository {
  listTenantsForUser(userId: string): Promise<readonly TenantRecord[]>;
  findTenantForUser(
    userId: string,
    slug: string,
  ): Promise<TenantRecord | undefined>;
  createTenant(input: {
    readonly userId: string;
    readonly email?: string | undefined;
    readonly slug: string;
    readonly name: string;
  }): Promise<TenantRecord>;

  listTenantMembers(
    userId: string,
    tenantId: number,
  ): Promise<readonly TenantMemberRecord[]>;
  updateTenantMemberRole(input: {
    readonly userId: string;
    readonly tenantId: number;
    readonly memberId: number;
    readonly role: TenantRole;
  }): Promise<TenantMemberRecord>;
  removeTenantMember(input: {
    readonly userId: string;
    readonly tenantId: number;
    readonly memberId: number;
  }): Promise<boolean>;

  listPendingInvites(
    userId: string,
    tenantId: number,
  ): Promise<readonly TenantInviteRecord[]>;
  createTenantInvite(input: {
    readonly userId: string;
    readonly tenantId: number;
    readonly email: string;
    readonly role: InviteRole;
    readonly tokenHash: string;
    readonly expiresAt: string;
  }): Promise<TenantInviteRecord>;
  revokeTenantInvite(input: {
    readonly userId: string;
    readonly tenantId: number;
    readonly inviteId: number;
  }): Promise<boolean>;
  acceptTenantInvite(input: {
    readonly userId: string;
    readonly email: string;
    readonly tokenHash: string;
  }): Promise<{
    readonly tenant: TenantRecord;
    readonly member: TenantMemberRecord;
  }>;

  listContracts(
    userId: string,
    tenantId: number,
  ): Promise<readonly ContractRecord[]>;
  getContract(
    userId: string,
    tenantId: number,
    name: string,
  ): Promise<
    | {
        readonly contract: ContractRecord;
        readonly revisions: readonly ContractRevisionRecord[];
      }
    | undefined
  >;
  upsertContractRevision(input: {
    readonly tenantId: number;
    readonly userId: string;
    readonly name: string;
    readonly description?: string | undefined;
    readonly baseUrl: string;
    readonly allowedHosts: readonly string[];
    readonly allowInsecureHttp: boolean;
    readonly revisionHash: string;
    readonly specContent: string;
    readonly sourceKind: "upload" | "paste" | "url";
    readonly strict: boolean;
    readonly toolCount: number;
    readonly toolsSummary: readonly CompiledToolSummary[];
    readonly diagnostics: readonly CompileDiagnostic[];
  }): Promise<{
    readonly contract: ContractRecord;
    readonly revision: ContractRevisionRecord;
  }>;
  updateContract(input: {
    readonly userId: string;
    readonly tenantId: number;
    readonly currentName: string;
    readonly name?: string | undefined;
    readonly description?: string | null | undefined;
    readonly baseUrl?: string | undefined;
    readonly allowedHosts?: readonly string[] | undefined;
    readonly allowInsecureHttp?: boolean | undefined;
  }): Promise<ContractRecord>;
  deleteContract(input: {
    readonly userId: string;
    readonly tenantId: number;
    readonly name: string;
  }): Promise<boolean>;
  deleteContractRevision(input: {
    readonly userId: string;
    readonly tenantId: number;
    readonly name: string;
    readonly revisionHash: string;
  }): Promise<boolean>;
  findBundlesReferencingContract(input: {
    readonly userId: string;
    readonly tenantId: number;
    readonly contractName: string;
    readonly revisionHash?: string | undefined;
  }): Promise<readonly string[]>;

  listBundles(
    userId: string,
    tenantId: number,
  ): Promise<readonly BundleRecord[]>;
  getBundle(
    userId: string,
    tenantId: number,
    slug: string,
  ): Promise<
    | {
        readonly bundle: BundleRecord;
        readonly revisions: readonly BundleRevisionRecord[];
      }
    | undefined
  >;
  upsertBundleRevision(input: {
    readonly tenantId: number;
    readonly userId: string;
    readonly slug: string;
    readonly name: string;
    readonly description?: string | undefined;
    readonly maxTools: number;
    readonly transport: "http" | "stdio";
    readonly revisionHash: string;
    readonly definition: DeclarativeAdminBundleDefinition;
    readonly toolCount: number;
    readonly requiredScopes: readonly string[];
  }): Promise<{
    readonly bundle: BundleRecord;
    readonly revision: BundleRevisionRecord;
  }>;
  updateBundle(input: {
    readonly userId: string;
    readonly tenantId: number;
    readonly currentSlug: string;
    readonly slug?: string | undefined;
    readonly name?: string | undefined;
    readonly description?: string | null | undefined;
    readonly maxTools?: number | undefined;
    readonly transport?: "http" | "stdio" | undefined;
  }): Promise<BundleRecord>;
  deleteBundle(input: {
    readonly userId: string;
    readonly tenantId: number;
    readonly slug: string;
  }): Promise<boolean>;

  recordAuditEvent?(input: AuditEventInput): Promise<void>;
  ping?(): Promise<boolean>;
  close?(): Promise<void>;
}
