import { createHash } from "node:crypto";

import { compileOpenApi } from "@chainmcp/compiler";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import { createRequireTenant } from "../plugins/auth.js";
import {
  ContractParamsSchema,
  CreateContractBodySchema,
  TenantParamsSchema,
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
      },
    },
    async (request, reply) => {
      const tenant = request.tenant!;
      const contracts = await deps.repository.listContracts(
        request.user!.id,
        tenant.id,
      );
      return reply.code(200).send({
        contracts: contracts.map((contract) => ({
          ...contract,
          latestRevision: contract.latestRevision
            ? summarizeContractRevision(contract.latestRevision)
            : undefined,
        })),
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
}
