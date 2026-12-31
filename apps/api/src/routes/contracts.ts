import { createHash } from "node:crypto";

import { compileOpenApi } from "@chainmcp/compiler";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import { paginateItems, PaginationQuerySchema } from "../pagination.js";
import { createRequireTenant } from "../plugins/auth.js";
import {
  ContractParamsSchema,
  ContractRevisionParamsSchema,
  CreateContractBodySchema,
  TenantParamsSchema,
  UpdateContractBodySchema,
  validateDestination,
} from "../schemas.js";
import type {
  ApiRepository,
  CompiledToolSummary,
  ContractRevisionRecord,
} from "../types.js";

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function summarizeContractRevision(revision: ContractRevisionRecord) {
  const { specContent: _omitted, ...summary } = revision;
  void _omitted;
  return summary;
}

export async function registerContractRoutes(
  app: FastifyInstance,
  deps: { readonly repository: ApiRepository },
): Promise<void> {
  app.addHook("preHandler", createRequireTenant(deps.repository));
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/tenants/:tenantSlug/contracts",
    {
      schema: {
        tags: ["contracts"],
        summary: "List contracts for a tenant",
        security: [{ bearerAuth: [] }],
        params: TenantParamsSchema,
        querystring: PaginationQuerySchema,
      },
    },
    async (request, reply) => {
      const tenant = request.tenant!;
      const allContracts = await deps.repository.listContracts(
        request.user!.id,
        tenant.id,
      );
      const { items: contracts, pagination } = paginateItems(
        allContracts,
        request.query,
      );
      return reply.code(200).send({
        contracts: contracts.map((contract) => ({
          ...contract,
          latestRevision: contract.latestRevision
            ? summarizeContractRevision(contract.latestRevision)
            : undefined,
        })),
        pagination,
      });
    },
  );

  typed.post(
    "/tenants/:tenantSlug/contracts",
    {
      schema: {
        tags: ["contracts"],
        summary: "Compile and store an OpenAPI contract revision",
        security: [{ bearerAuth: [] }],
        params: TenantParamsSchema,
        body: CreateContractBodySchema,
      },
    },
    async (request, reply) => {
      const tenant = request.tenant!;
      const body = request.body;
      const dest = validateDestination({
        baseUrl: body.baseUrl,
        allowedHosts: body.allowedHosts,
        allowInsecureHttp: body.allowInsecureHttp === true,
      });
      if (!dest.ok) {
        return reply.code(400).send({
          error: { code: "DESTINATION_INVALID", message: dest.error },
        });
      }
      const compiled = compileOpenApi(body.specContent, {
        strict: body.strict,
      });
      if (!compiled.ok) {
        return reply.code(422).send({
          error: {
            code: "CONTRACT_COMPILE_FAILED",
            message: "OpenAPI contract failed compilation",
            diagnostics: compiled.diagnostics,
          },
        });
      }
      const toolsSummary: CompiledToolSummary[] = compiled.tools.map(
        (tool) => ({
          name: tool.name,
          method: tool.method.toUpperCase(),
          path: tool.path,
          description: tool.description,
          requiredScopes: tool.operation.requiredScopes ?? [],
        }),
      );
      const revisionHash = sha256Hex(body.specContent);
      const saved = await deps.repository.upsertContractRevision({
        tenantId: tenant.id,
        userId: request.user!.id,
        name: body.name,
        description: body.description,
        baseUrl: dest.baseUrl,
        allowedHosts: dest.allowedHosts,
        allowInsecureHttp: body.allowInsecureHttp === true,
        revisionHash,
        specContent: body.specContent,
        sourceKind: body.sourceKind,
        strict: body.strict,
        toolCount: toolsSummary.length,
        toolsSummary,
        diagnostics: compiled.diagnostics,
      });
      return reply.code(201).send({
        contract: {
          ...saved.contract,
          latestRevision: summarizeContractRevision(saved.revision),
        },
        revision: summarizeContractRevision(saved.revision),
      });
    },
  );

  typed.get(
    "/tenants/:tenantSlug/contracts/:contractName",
    {
      schema: {
        tags: ["contracts"],
        summary: "Get contract details and revision history",
        security: [{ bearerAuth: [] }],
        params: ContractParamsSchema,
      },
    },
    async (request, reply) => {
      const tenant = request.tenant!;
      let contractName: string;
      try {
        contractName = decodeURIComponent(request.params.contractName);
      } catch {
        return reply.code(400).send({
          error: {
            code: "INVALID_REQUEST",
            message: "Invalid contract name encoding",
          },
        });
      }
      const found = await deps.repository.getContract(
        request.user!.id,
        tenant.id,
        contractName,
      );
      if (!found) {
        return reply.code(404).send({
          error: {
            code: "CONTRACT_NOT_FOUND",
            message: `Contract '${contractName}' not found`,
          },
        });
      }
      return reply.code(200).send({
        contract: {
          ...found.contract,
          latestRevision: found.contract.latestRevision
            ? summarizeContractRevision(found.contract.latestRevision)
            : undefined,
        },
        revisions: found.revisions.map(summarizeContractRevision),
      });
    },
  );

  typed.patch(
    "/tenants/:tenantSlug/contracts/:contractName",
    {
      schema: {
        tags: ["contracts"],
        summary: "Update contract metadata (name, description, destination)",
        security: [{ bearerAuth: [] }],
        params: ContractParamsSchema,
        body: UpdateContractBodySchema,
      },
    },
    async (request, reply) => {
      const tenant = request.tenant!;
      let currentName: string;
      try {
        currentName = decodeURIComponent(request.params.contractName);
      } catch {
        return reply.code(400).send({
          error: {
            code: "INVALID_REQUEST",
            message: "Invalid contract name encoding",
          },
        });
      }
      const existing = await deps.repository.getContract(
        request.user!.id,
        tenant.id,
        currentName,
      );
      if (!existing) {
        return reply.code(404).send({
          error: {
            code: "CONTRACT_NOT_FOUND",
            message: `Contract '${currentName}' not found`,
          },
        });
      }

      const body = request.body;
      if (body.name !== undefined && body.name !== currentName) {
        const referencingBundles =
          await deps.repository.findBundlesReferencingContract({
            userId: request.user!.id,
            tenantId: tenant.id,
            contractName: currentName,
          });
        if (referencingBundles.length > 0) {
          return reply.code(409).send({
            error: {
              code: "CONTRACT_IN_USE",
              message: `Cannot rename contract '${currentName}' because it is referenced by bundle(s): ${referencingBundles.join(", ")}`,
              bundles: referencingBundles,
            },
          });
        }
      }

      let nextBaseUrl = existing.contract.baseUrl;
      let nextAllowedHosts = existing.contract.allowedHosts;
      let nextAllowInsecureHttp = existing.contract.allowInsecureHttp;
      const destinationChanged =
        body.baseUrl !== undefined ||
        body.allowedHosts !== undefined ||
        body.allowInsecureHttp !== undefined;
      if (destinationChanged) {
        const dest = validateDestination({
          baseUrl: body.baseUrl ?? existing.contract.baseUrl,
          allowedHosts: body.allowedHosts ?? existing.contract.allowedHosts,
          allowInsecureHttp:
            body.allowInsecureHttp ?? existing.contract.allowInsecureHttp,
        });
        if (!dest.ok) {
          return reply.code(400).send({
            error: { code: "DESTINATION_INVALID", message: dest.error },
          });
        }
        nextBaseUrl = dest.baseUrl;
        nextAllowedHosts = dest.allowedHosts;
        nextAllowInsecureHttp =
          body.allowInsecureHttp ?? existing.contract.allowInsecureHttp;
      }

      const updated = await deps.repository.updateContract({
        userId: request.user!.id,
        tenantId: tenant.id,
        currentName,
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.description !== undefined
          ? { description: body.description }
          : {}),
        ...(destinationChanged
          ? {
              baseUrl: nextBaseUrl,
              allowedHosts: nextAllowedHosts,
              allowInsecureHttp: nextAllowInsecureHttp,
            }
          : {}),
      });
      return reply.code(200).send({
        contract: {
          ...updated,
          latestRevision: updated.latestRevision
            ? summarizeContractRevision(updated.latestRevision)
            : undefined,
        },
      });
    },
  );

  typed.delete(
    "/tenants/:tenantSlug/contracts/:contractName",
    {
      schema: {
        tags: ["contracts"],
        summary: "Delete a contract and all its revisions",
        security: [{ bearerAuth: [] }],
        params: ContractParamsSchema,
      },
    },
    async (request, reply) => {
      const tenant = request.tenant!;
      let contractName: string;
      try {
        contractName = decodeURIComponent(request.params.contractName);
      } catch {
        return reply.code(400).send({
          error: {
            code: "INVALID_REQUEST",
            message: "Invalid contract name encoding",
          },
        });
      }
      const existing = await deps.repository.getContract(
        request.user!.id,
        tenant.id,
        contractName,
      );
      if (!existing) {
        return reply.code(404).send({
          error: {
            code: "CONTRACT_NOT_FOUND",
            message: `Contract '${contractName}' not found`,
          },
        });
      }
      const referencingBundles =
        await deps.repository.findBundlesReferencingContract({
          userId: request.user!.id,
          tenantId: tenant.id,
          contractName,
        });
      if (referencingBundles.length > 0) {
        return reply.code(409).send({
          error: {
            code: "CONTRACT_IN_USE",
            message: `Cannot delete contract '${contractName}' because it is referenced by bundle(s): ${referencingBundles.join(", ")}`,
            bundles: referencingBundles,
          },
        });
      }
      const deleted = await deps.repository.deleteContract({
        userId: request.user!.id,
        tenantId: tenant.id,
        name: contractName,
      });
      return reply.code(200).send({ deleted });
    },
  );

  typed.delete(
    "/tenants/:tenantSlug/contracts/:contractName/revisions/:revisionHash",
    {
      schema: {
        tags: ["contracts"],
        summary: "Delete a single contract revision",
        security: [{ bearerAuth: [] }],
        params: ContractRevisionParamsSchema,
      },
    },
    async (request, reply) => {
      const tenant = request.tenant!;
      let contractName: string;
      try {
        contractName = decodeURIComponent(request.params.contractName);
      } catch {
        return reply.code(400).send({
          error: {
            code: "INVALID_REQUEST",
            message: "Invalid contract name encoding",
          },
        });
      }
      const { revisionHash } = request.params;
      const existing = await deps.repository.getContract(
        request.user!.id,
        tenant.id,
        contractName,
      );
      if (!existing) {
        return reply.code(404).send({
          error: {
            code: "CONTRACT_NOT_FOUND",
            message: `Contract '${contractName}' not found`,
          },
        });
      }
      if (!existing.revisions.some((r) => r.revisionHash === revisionHash)) {
        return reply.code(404).send({
          error: {
            code: "CONTRACT_REVISION_NOT_FOUND",
            message: `Revision '${revisionHash}' not found for contract '${contractName}'`,
          },
        });
      }
      const referencingBundles =
        await deps.repository.findBundlesReferencingContract({
          userId: request.user!.id,
          tenantId: tenant.id,
          contractName,
          revisionHash,
        });
      if (referencingBundles.length > 0) {
        return reply.code(409).send({
          error: {
            code: "REVISION_IN_USE",
            message: `Cannot delete revision '${revisionHash.slice(0, 12)}' because it is pinned by bundle(s): ${referencingBundles.join(", ")}`,
            bundles: referencingBundles,
          },
        });
      }
      const deleted = await deps.repository.deleteContractRevision({
        userId: request.user!.id,
        tenantId: tenant.id,
        name: contractName,
        revisionHash,
      });
      return reply.code(200).send({ deleted });
    },
  );
}
