import { readFile } from "node:fs/promises";
import path from "node:path";

import type { DeclarativeAdminBundleDefinition } from "@chainmcp/admin";
import type { CompileDiagnostic } from "@chainmcp/compiler";
import pg from "pg";

import { inferDatabaseSsl, stripSslQueryParams } from "./config.js";
import type {
  ApiConfig,
  ApiRepository,
  BundleRecord,
  BundleRevisionRecord,
  CompiledToolSummary,
  ContractRecord,
  ContractRevisionRecord,
  TenantRecord,
  TenantRole,
} from "./types.js";

export class RepositoryConflictError extends Error {
  public readonly code = "CONFLICT";

  constructor(message: string) {
    super(message);
    this.name = "RepositoryConflictError";
  }
}

function isoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function mapTenantRow(row: Record<string, unknown>): TenantRecord {
  return {
    id: Number(row.id),
    slug: String(row.slug),
    name: String(row.name),
    role: String(row.role) as TenantRole,
    createdAt: isoString(row.created_at),
    updatedAt: isoString(row.updated_at),
  };
}

function mapContractRevisionRow(
  row: Record<string, unknown>,
): ContractRevisionRecord {
  return {
    id: Number(row.id),
    contractId: Number(row.contract_id),
    revisionHash: String(row.revision_hash),
    specContent: String(row.spec_content),
    sourceKind: String(row.source_kind) as "upload" | "paste" | "url",
    strict: row.strict === true,
    toolCount: Number(row.tool_count),
    toolsSummary: (Array.isArray(row.tools_summary)
      ? row.tools_summary
      : []) as CompiledToolSummary[],
    diagnostics: (Array.isArray(row.diagnostics)
      ? row.diagnostics
      : []) as CompileDiagnostic[],
    createdAt: isoString(row.created_at),
  };
}

function mapContractRow(
  row: Record<string, unknown>,
  latestRevision?: ContractRevisionRecord,
): ContractRecord {
  return {
    id: Number(row.id),
    tenantId: Number(row.tenant_id),
    name: String(row.name),
    ...(typeof row.description === "string"
      ? { description: row.description }
      : {}),
    baseUrl: String(row.base_url),
    allowedHosts: Array.isArray(row.allowed_hosts)
      ? row.allowed_hosts.map(String)
      : [],
    allowInsecureHttp: row.allow_insecure_http === true,
    createdAt: isoString(row.created_at),
    updatedAt: isoString(row.updated_at),
    ...(latestRevision !== undefined ? { latestRevision } : {}),
  };
}

function mapBundleRevisionRow(
  row: Record<string, unknown>,
): BundleRevisionRecord {
  return {
    id: Number(row.id),
    bundleId: Number(row.bundle_id),
    revisionHash: String(row.revision_hash),
    definition: row.definition as DeclarativeAdminBundleDefinition,
    toolCount: Number(row.tool_count),
    requiredScopes: Array.isArray(row.required_scopes)
      ? row.required_scopes.map(String)
      : [],
    createdAt: isoString(row.created_at),
  };
}

function mapBundleRow(
  row: Record<string, unknown>,
  latestRevision?: BundleRevisionRecord,
): BundleRecord {
  return {
    id: Number(row.id),
    tenantId: Number(row.tenant_id),
    slug: String(row.slug),
    name: String(row.name),
    ...(typeof row.description === "string"
      ? { description: row.description }
      : {}),
    maxTools: Number(row.max_tools),
    transport: String(row.transport) as "http" | "stdio",
    createdAt: isoString(row.created_at),
    updatedAt: isoString(row.updated_at),
    ...(latestRevision !== undefined ? { latestRevision } : {}),
  };
}

function isPgUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "23505"
  );
}

/**
 * PostgreSQL repository using explicit `chain_mcp.<table>` qualification on
 * every query so it never depends on `search_path` and never touches `public`.
 */
export class PostgresApiRepository implements ApiRepository {
  private readonly config: Pick<
    ApiConfig,
    | "databaseUrl"
    | "databaseSsl"
    | "databaseSslRejectUnauthorized"
    | "databaseSslRootCert"
    | "databasePoolMax"
    | "databaseConnectionTimeoutMs"
    | "databaseIdleTimeoutMs"
  >;
  private poolPromise: Promise<pg.Pool> | undefined;

  constructor(
    config: Pick<
      ApiConfig,
      | "databaseUrl"
      | "databaseSsl"
      | "databaseSslRejectUnauthorized"
      | "databaseSslRootCert"
      | "databasePoolMax"
      | "databaseConnectionTimeoutMs"
      | "databaseIdleTimeoutMs"
    >,
  ) {
    if (!config.databaseUrl) {
      throw new Error("DATABASE_URL is required for PostgresApiRepository");
    }
    this.config = config;
  }

  private async getPool(): Promise<pg.Pool> {
    if (!this.poolPromise) {
      this.poolPromise = (async () => {
        const originalConnectionString = this.config.databaseUrl!;
        const connectionString = stripSslQueryParams(originalConnectionString);
        const useSsl = inferDatabaseSsl(
          originalConnectionString,
          this.config.databaseSsl,
        );
        let ssl: pg.PoolConfig["ssl"] = false;
        if (useSsl) {
          const rootCert = this.config.databaseSslRootCert;
          if (rootCert) {
            const ca = rootCert.includes("BEGIN CERTIFICATE")
              ? rootCert
              : await readFile(path.resolve(rootCert));
            ssl = { rejectUnauthorized: true, ca };
          } else {
            ssl = {
              rejectUnauthorized: this.config.databaseSslRejectUnauthorized,
            };
          }
        }
        const pool = new pg.Pool({
          connectionString,
          max: this.config.databasePoolMax,
          connectionTimeoutMillis: this.config.databaseConnectionTimeoutMs,
          idleTimeoutMillis: this.config.databaseIdleTimeoutMs,
          ssl,
        });
        pool.on("error", (error) => {
          console.error(
            "chainmcp-api postgres pool error:",
            error instanceof Error ? error.message : String(error),
          );
        });
        return pool;
      })().catch((error: unknown) => {
        this.poolPromise = undefined;
        throw error;
      });
    }
    return await this.poolPromise;
  }

  private async withUserContext<T>(
    userId: string,
    work: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await (await this.getPool()).connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [
        userId,
      ]);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async listTenantsForUser(userId: string): Promise<readonly TenantRecord[]> {
    return await this.withUserContext(userId, async (client) => {
      const result = await client.query(
        `SELECT t.id, t.slug, t.name, m.role, t.created_at, t.updated_at
         FROM chain_mcp.tenants t
         JOIN chain_mcp.tenant_members m ON m.tenant_id = t.id
         WHERE m.user_id = $1
         ORDER BY t.created_at ASC, t.slug ASC`,
        [userId],
      );
      return result.rows.map(mapTenantRow);
    });
  }

  async findTenantForUser(
    userId: string,
    slug: string,
  ): Promise<TenantRecord | undefined> {
    return await this.withUserContext(userId, async (client) => {
      const result = await client.query(
        `SELECT t.id, t.slug, t.name, m.role, t.created_at, t.updated_at
         FROM chain_mcp.tenants t
         JOIN chain_mcp.tenant_members m ON m.tenant_id = t.id
         WHERE m.user_id = $1 AND t.slug = $2`,
        [userId, slug],
      );
      return result.rows[0] ? mapTenantRow(result.rows[0]) : undefined;
    });
  }

  async createTenant(input: {
    readonly userId: string;
    readonly slug: string;
    readonly name: string;
  }): Promise<TenantRecord> {
    try {
      return await this.withUserContext(input.userId, async (client) => {
        const tenantResult = await client.query(
          `INSERT INTO chain_mcp.tenants (slug, name, created_by)
           VALUES ($1, $2, $3)
           RETURNING id, slug, name, created_at, updated_at`,
          [input.slug, input.name, input.userId],
        );
        const tenant = tenantResult.rows[0];
        if (!tenant) {
          throw new Error("Failed to insert tenant");
        }
        await client.query(
          `INSERT INTO chain_mcp.tenant_members (tenant_id, user_id, role)
           VALUES ($1, $2, 'owner')`,
          [tenant.id, input.userId],
        );
        return mapTenantRow({ ...tenant, role: "owner" });
      });
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new RepositoryConflictError(
          `Tenant slug '${input.slug}' is already taken`,
        );
      }
      throw error;
    }
  }

  async listContracts(
    userId: string,
    tenantId: number,
  ): Promise<readonly ContractRecord[]> {
    return await this.withUserContext(userId, async (client) => {
      const result = await client.query(
        `SELECT c.id, c.tenant_id, c.name, c.description, c.base_url, c.allowed_hosts,
                c.allow_insecure_http, c.created_at, c.updated_at,
                r.id AS rev_id, r.contract_id AS rev_contract_id,
                r.revision_hash AS rev_hash, r.spec_content AS rev_spec_content,
                r.source_kind AS rev_source_kind, r.strict AS rev_strict,
                r.tool_count AS rev_tool_count, r.tools_summary AS rev_tools_summary,
                r.diagnostics AS rev_diagnostics, r.created_at AS rev_created_at
         FROM chain_mcp.contracts c
         LEFT JOIN LATERAL (
           SELECT * FROM chain_mcp.contract_revisions cr
           WHERE cr.contract_id = c.id
           ORDER BY cr.created_at DESC, cr.id DESC
           LIMIT 1
         ) r ON true
         WHERE c.tenant_id = $1
         ORDER BY c.name ASC`,
        [tenantId],
      );
      return result.rows.map((row) => {
        const latestRevision =
          row.rev_id !== null && row.rev_id !== undefined
            ? mapContractRevisionRow({
                id: row.rev_id,
                contract_id: row.rev_contract_id,
                revision_hash: row.rev_hash,
                spec_content: row.rev_spec_content,
                source_kind: row.rev_source_kind,
                strict: row.rev_strict,
                tool_count: row.rev_tool_count,
                tools_summary: row.rev_tools_summary,
                diagnostics: row.rev_diagnostics,
                created_at: row.rev_created_at,
              })
            : undefined;
        return mapContractRow(row, latestRevision);
      });
    });
  }

  async getContract(
    userId: string,
    tenantId: number,
    name: string,
  ): Promise<
    | {
        readonly contract: ContractRecord;
        readonly revisions: readonly ContractRevisionRecord[];
      }
    | undefined
  > {
    return await this.withUserContext(userId, async (client) => {
      const contractResult = await client.query(
        `SELECT id, tenant_id, name, description, base_url, allowed_hosts,
                allow_insecure_http, created_at, updated_at
         FROM chain_mcp.contracts
         WHERE tenant_id = $1 AND name = $2`,
        [tenantId, name],
      );
      const contractRow = contractResult.rows[0];
      if (!contractRow) {
        return undefined;
      }
      const revisionsResult = await client.query(
        `SELECT id, contract_id, revision_hash, spec_content, source_kind, strict,
                tool_count, tools_summary, diagnostics, created_at
         FROM chain_mcp.contract_revisions
         WHERE contract_id = $1
         ORDER BY created_at DESC, id DESC`,
        [contractRow.id],
      );
      const revisions = revisionsResult.rows.map(mapContractRevisionRow);
      return {
        contract: mapContractRow(contractRow, revisions[0]),
        revisions,
      };
    });
  }

  async upsertContractRevision(input: {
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
  }> {
    return await this.withUserContext(input.userId, async (client) => {
      const contractResult = await client.query(
        `INSERT INTO chain_mcp.contracts (
           tenant_id, name, description, base_url, allowed_hosts,
           allow_insecure_http, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, name) DO UPDATE SET
           description = EXCLUDED.description,
           base_url = EXCLUDED.base_url,
           allowed_hosts = EXCLUDED.allowed_hosts,
           allow_insecure_http = EXCLUDED.allow_insecure_http,
           updated_at = now()
         RETURNING id, tenant_id, name, description, base_url, allowed_hosts,
                   allow_insecure_http, created_at, updated_at`,
        [
          input.tenantId,
          input.name,
          input.description ?? null,
          input.baseUrl,
          input.allowedHosts,
          input.allowInsecureHttp,
          input.userId,
        ],
      );
      const contractRow = contractResult.rows[0]!;
      const revResult = await client.query(
        `INSERT INTO chain_mcp.contract_revisions (
           contract_id, revision_hash, spec_content, source_kind, strict,
           tool_count, tools_summary, diagnostics, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)
         ON CONFLICT (contract_id, revision_hash) DO UPDATE SET
           source_kind = EXCLUDED.source_kind,
           strict = EXCLUDED.strict,
           tool_count = EXCLUDED.tool_count,
           tools_summary = EXCLUDED.tools_summary,
           diagnostics = EXCLUDED.diagnostics
         RETURNING id, contract_id, revision_hash, spec_content, source_kind,
                   strict, tool_count, tools_summary, diagnostics, created_at`,
        [
          contractRow.id,
          input.revisionHash,
          input.specContent,
          input.sourceKind,
          input.strict,
          input.toolCount,
          JSON.stringify(input.toolsSummary),
          JSON.stringify(input.diagnostics),
          input.userId,
        ],
      );
      const revision = mapContractRevisionRow(revResult.rows[0]!);
      return { contract: mapContractRow(contractRow, revision), revision };
    });
  }

  async listBundles(
    userId: string,
    tenantId: number,
  ): Promise<readonly BundleRecord[]> {
    return await this.withUserContext(userId, async (client) => {
      const result = await client.query(
        `SELECT b.id, b.tenant_id, b.slug, b.name, b.description, b.max_tools,
                b.transport, b.created_at, b.updated_at,
                r.id AS rev_id, r.bundle_id AS rev_bundle_id,
                r.revision_hash AS rev_hash, r.definition AS rev_definition,
                r.tool_count AS rev_tool_count,
                r.required_scopes AS rev_required_scopes,
                r.created_at AS rev_created_at
         FROM chain_mcp.bundles b
         LEFT JOIN LATERAL (
           SELECT * FROM chain_mcp.bundle_revisions br
           WHERE br.bundle_id = b.id
           ORDER BY br.created_at DESC, br.id DESC
           LIMIT 1
         ) r ON true
         WHERE b.tenant_id = $1
         ORDER BY b.slug ASC`,
        [tenantId],
      );
      return result.rows.map((row) => {
        const latestRevision =
          row.rev_id !== null && row.rev_id !== undefined
            ? mapBundleRevisionRow({
                id: row.rev_id,
                bundle_id: row.rev_bundle_id,
                revision_hash: row.rev_hash,
                definition: row.rev_definition,
                tool_count: row.rev_tool_count,
                required_scopes: row.rev_required_scopes,
                created_at: row.rev_created_at,
              })
            : undefined;
        return mapBundleRow(row, latestRevision);
      });
    });
  }

  async getBundle(
    userId: string,
    tenantId: number,
    slug: string,
  ): Promise<
    | {
        readonly bundle: BundleRecord;
        readonly revisions: readonly BundleRevisionRecord[];
      }
    | undefined
  > {
    return await this.withUserContext(userId, async (client) => {
      const bundleResult = await client.query(
        `SELECT id, tenant_id, slug, name, description, max_tools, transport,
                created_at, updated_at
         FROM chain_mcp.bundles
         WHERE tenant_id = $1 AND slug = $2`,
        [tenantId, slug],
      );
      const bundleRow = bundleResult.rows[0];
      if (!bundleRow) {
        return undefined;
      }
      const revisionsResult = await client.query(
        `SELECT id, bundle_id, revision_hash, definition, tool_count,
                required_scopes, created_at
         FROM chain_mcp.bundle_revisions
         WHERE bundle_id = $1
         ORDER BY created_at DESC, id DESC`,
        [bundleRow.id],
      );
      const revisions = revisionsResult.rows.map(mapBundleRevisionRow);
      return {
        bundle: mapBundleRow(bundleRow, revisions[0]),
        revisions,
      };
    });
  }

  async upsertBundleRevision(input: {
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
  }> {
    return await this.withUserContext(input.userId, async (client) => {
      const bundleResult = await client.query(
        `INSERT INTO chain_mcp.bundles (
           tenant_id, slug, name, description, max_tools, transport, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, slug) DO UPDATE SET
           name = EXCLUDED.name,
           description = EXCLUDED.description,
           max_tools = EXCLUDED.max_tools,
           transport = EXCLUDED.transport,
           updated_at = now()
         RETURNING id, tenant_id, slug, name, description, max_tools, transport,
                   created_at, updated_at`,
        [
          input.tenantId,
          input.slug,
          input.name,
          input.description ?? null,
          input.maxTools,
          input.transport,
          input.userId,
        ],
      );
      const bundleRow = bundleResult.rows[0]!;
      const revResult = await client.query(
        `INSERT INTO chain_mcp.bundle_revisions (
           bundle_id, revision_hash, definition, tool_count,
           required_scopes, created_by
         )
         VALUES ($1, $2, $3::jsonb, $4, $5, $6)
         ON CONFLICT (bundle_id, revision_hash) DO UPDATE SET
           tool_count = EXCLUDED.tool_count,
           required_scopes = EXCLUDED.required_scopes
         RETURNING id, bundle_id, revision_hash, definition, tool_count,
                   required_scopes, created_at`,
        [
          bundleRow.id,
          input.revisionHash,
          JSON.stringify(input.definition),
          input.toolCount,
          input.requiredScopes,
          input.userId,
        ],
      );
      const revision = mapBundleRevisionRow(revResult.rows[0]!);
      return { bundle: mapBundleRow(bundleRow, revision), revision };
    });
  }

  async ping(): Promise<boolean> {
    try {
      const result = await (await this.getPool()).query("SELECT 1 AS alive");
      return result.rows[0]?.alive === 1;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (!this.poolPromise) return;
    const pool = await this.poolPromise.catch(() => undefined);
    this.poolPromise = undefined;
    if (pool) {
      await pool.end();
    }
  }
}
