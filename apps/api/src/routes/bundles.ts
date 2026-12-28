import { createHash } from "node:crypto";

import type { DeclarativeAdminBundleDefinition } from "@chainmcp/admin";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import { exportBundleZip, resolveBundleDestination } from "../bundle-export.js";
import { createRequireTenant } from "../plugins/auth.js";
import {
  BundleParamsSchema,
  CreateBundleBodySchema,
  ExportBundleQuerySchema,
  MUTATION_METHODS,
  TenantParamsSchema,
} from "../schemas.js";
import type {
  ApiRepository,
  ContractRecord,
  ContractRevisionRecord,
} from "../types.js";

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export async function registerBundleRoutes(
  app: FastifyInstance,
  deps: {
    readonly repository: ApiRepository;
    readonly generatorVersion?: string | undefined;
  },
): Promise<void> {
  app.addHook("preHandler", createRequireTenant(deps.repository));
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/tenants/:tenantSlug/bundles",
    {
      schema: {
        tags: ["bundles"],
        summary: "List bundles for a tenant",
        security: [{ bearerAuth: [] }],
        params: TenantParamsSchema,
      },
    },
    async (request, reply) => {
      const tenant = request.tenant!;
      const bundles = await deps.repository.listBundles(
        request.user!.id,
        tenant.id,
      );
      return reply.code(200).send({ bundles });
    },
  );

  typed.post(
    "/tenants/:tenantSlug/bundles",
    {
      schema: {
        tags: ["bundles"],
        summary: "Validate and save a curated bundle revision",
        security: [{ bearerAuth: [] }],
        params: TenantParamsSchema,
        body: CreateBundleBodySchema,
      },
    },
    async (request, reply) => {
      const tenant = request.tenant!;
      const body = request.body;

      if (body.tools.length > body.maxTools) {
        return reply.code(400).send({
          error: {
            code: "BUNDLE_TOO_LARGE",
            message: `Bundle selects ${body.tools.length} tools, exceeding maxTools (${body.maxTools})`,
          },
        });
      }

      const contractCache = new Map<
        string,
        {
          readonly contract: ContractRecord;
          readonly revisions: readonly ContractRevisionRecord[];
        }
      >();
      const sourceContracts: ContractRecord[] = [];
      const seenContractIds = new Set<number>();
      const visibleNames = new Set<string>();
      const requiredScopes = new Set<string>();
      const resolvedTools: Array<
        DeclarativeAdminBundleDefinition["tools"][number]
      > = [];

      for (const entry of body.tools) {
        let found = contractCache.get(entry.contract);
        if (!found) {
          found = await deps.repository.getContract(
            request.user!.id,
            tenant.id,
            entry.contract,
          );
          if (!found) {
            return reply.code(400).send({
              error: {
                code: "CONTRACT_NOT_FOUND",
                message: `Referenced contract '${entry.contract}' not found`,
              },
            });
          }
          contractCache.set(entry.contract, found);
        }
        const revision = entry.revisionId
          ? found.revisions.find(
              (candidate) => candidate.revisionHash === entry.revisionId,
            )
          : found.revisions[0];
        if (!revision) {
          return reply.code(400).send({
            error: {
              code: "CONTRACT_REVISION_NOT_FOUND",
              message: `Revision '${entry.revisionId ?? "latest"}' not found for contract '${entry.contract}'`,
            },
          });
        }
        const summary = revision.toolsSummary.find(
          (tool) => tool.name === entry.tool,
        );
        if (!summary) {
          return reply.code(400).send({
            error: {
              code: "TOOL_NOT_FOUND",
              message: `Tool '${entry.tool}' not found in contract '${entry.contract}' revision '${revision.revisionHash}'`,
            },
          });
        }
        if (
          entry.cache !== undefined &&
          MUTATION_METHODS.has(summary.method.toLowerCase())
        ) {
          return reply.code(400).send({
            error: {
              code: "MUTATION_CACHE_FORBIDDEN",
              message: `Caching cannot be enabled on mutation tool '${entry.contract}.${entry.tool}' (${summary.method})`,
            },
          });
        }
        const baseVisible = entry.name ?? entry.tool;
        const visibleName = entry.prefix
          ? `${entry.prefix}__${baseVisible}`
          : baseVisible;
        if (visibleNames.has(visibleName)) {
          return reply.code(400).send({
            error: {
              code: "TOOL_NAME_COLLISION",
              message: `Duplicate visible tool name '${visibleName}' in bundle`,
            },
          });
        }
        visibleNames.add(visibleName);
        for (const scope of summary.requiredScopes) {
          requiredScopes.add(scope);
        }
        if (!seenContractIds.has(found.contract.id)) {
          seenContractIds.add(found.contract.id);
          sourceContracts.push(found.contract);
        }
        const projection =
          entry.projection !== undefined
            ? {
                ...(entry.projection.include !== undefined
                  ? { include: entry.projection.include }
                  : {}),
                ...(entry.projection.exclude !== undefined
                  ? { exclude: entry.projection.exclude }
                  : {}),
              }
            : undefined;
        resolvedTools.push({
          contract: found.contract.name,
          tool: entry.tool,
          revisionId: revision.revisionHash,
          ...(entry.prefix !== undefined ? { prefix: entry.prefix } : {}),
          ...(entry.name !== undefined ? { name: entry.name } : {}),
          ...(entry.description !== undefined
            ? { description: entry.description }
            : {}),
          ...(projection !== undefined ? { projection } : {}),
          ...(entry.cache !== undefined ? { cache: entry.cache } : {}),
        });
      }

      if (!resolveBundleDestination(sourceContracts)) {
        return reply.code(400).send({
          error: {
            code: "ALLOWLIST_INTERSECTION_EMPTY",
            message: "Selected contracts share no common allowedHosts entry",
          },
        });
      }
      const baseUrls = new Set(
        sourceContracts.map((contract) => contract.baseUrl),
      );
      if (baseUrls.size > 1) {
        return reply.code(400).send({
          error: {
            code: "BUNDLE_DESTINATION_MISMATCH",
            message:
              "Selected contracts must share one baseUrl because a bundle server has a single upstream destination",
          },
        });
      }

      const definition: DeclarativeAdminBundleDefinition = {
        maxTools: body.maxTools,
        tools: resolvedTools,
      };
      const revisionHash = sha256Hex(JSON.stringify(definition));
      const saved = await deps.repository.upsertBundleRevision({
        tenantId: tenant.id,
        userId: request.user!.id,
        slug: body.slug,
        name: body.name,
        description: body.description,
        maxTools: body.maxTools,
        transport: body.transport,
        revisionHash,
        definition,
        toolCount: resolvedTools.length,
        requiredScopes: [...requiredScopes].sort(),
      });
      return reply.code(201).send(saved);
    },
  );

  typed.get(
    "/tenants/:tenantSlug/bundles/:bundleSlug",
    {
      schema: {
        tags: ["bundles"],
        summary: "Get bundle details and revision history",
        security: [{ bearerAuth: [] }],
        params: BundleParamsSchema,
      },
    },
    async (request, reply) => {
      const tenant = request.tenant!;
      let bundleSlug: string;
      try {
        bundleSlug = decodeURIComponent(request.params.bundleSlug);
      } catch {
        return reply.code(400).send({
          error: {
            code: "INVALID_REQUEST",
            message: "Invalid bundle slug encoding",
          },
        });
      }
      const found = await deps.repository.getBundle(
        request.user!.id,
        tenant.id,
        bundleSlug,
      );
      if (!found) {
        return reply.code(404).send({
          error: {
            code: "BUNDLE_NOT_FOUND",
            message: `Bundle '${bundleSlug}' not found`,
          },
        });
      }
      return reply.code(200).send(found);
    },
  );

  typed.get(
    "/tenants/:tenantSlug/bundles/:bundleSlug/export",
    {
      schema: {
        tags: ["bundles"],
        summary: "Download a standalone self-hosted MCP server zip archive",
        security: [{ bearerAuth: [] }],
        params: BundleParamsSchema,
        querystring: ExportBundleQuerySchema,
      },
    },
    async (request, reply) => {
      const tenant = request.tenant!;
      let bundleSlug: string;
      try {
        bundleSlug = decodeURIComponent(request.params.bundleSlug);
      } catch {
        return reply.code(400).send({
          error: {
            code: "INVALID_REQUEST",
            message: "Invalid bundle slug encoding",
          },
        });
      }
      const found = await deps.repository.getBundle(
        request.user!.id,
        tenant.id,
        bundleSlug,
      );
      if (!found) {
        return reply.code(404).send({
          error: {
            code: "BUNDLE_NOT_FOUND",
            message: `Bundle '${bundleSlug}' not found`,
          },
        });
      }
      const revisionParam = request.query.revision;
      const bundleRevision = revisionParam
        ? found.revisions.find(
            (candidate) => candidate.revisionHash === revisionParam,
          )
        : found.revisions[0];
      if (!bundleRevision) {
        return reply.code(404).send({
          error: {
            code: "BUNDLE_REVISION_NOT_FOUND",
            message: `Bundle revision '${revisionParam ?? "latest"}' not found`,
          },
        });
      }
      const transport = request.query.transport;

      const contractsByName = new Map<
        string,
        {
          readonly contract: ContractRecord;
          readonly revisions: readonly ContractRevisionRecord[];
        }
      >();
      for (const tool of bundleRevision.definition.tools) {
        if (!contractsByName.has(tool.contract)) {
          const contractData = await deps.repository.getContract(
            request.user!.id,
            tenant.id,
            tool.contract,
          );
          if (!contractData) {
            return reply.code(409).send({
              error: {
                code: "SOURCE_CONTRACT_MISSING",
                message: `Source contract '${tool.contract}' is no longer available`,
              },
            });
          }
          contractsByName.set(tool.contract, contractData);
        }
      }

      const archive = await exportBundleZip({
        tenantSlug: tenant.slug,
        bundle: found.bundle,
        bundleRevision,
        contractsByName,
        transport,
        generatorVersion: deps.generatorVersion,
      });
      return reply
        .code(200)
        .header("Content-Type", archive.contentType)
        .header(
          "Content-Disposition",
          `attachment; filename="${archive.fileName}"`,
        )
        .header("Cache-Control", "no-store")
        .send(Buffer.from(archive.bytes));
    },
  );
}
