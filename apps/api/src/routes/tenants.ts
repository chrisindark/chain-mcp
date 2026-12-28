import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import { CreateTenantBodySchema } from "../schemas.js";
import type { ApiRepository } from "../types.js";

export async function registerTenantRoutes(
  app: FastifyInstance,
  deps: { readonly repository: ApiRepository },
): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/tenants",
    {
      schema: {
        tags: ["tenants"],
        summary: "List tenants for the authenticated user",
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const tenants = await deps.repository.listTenantsForUser(
        request.user!.id,
      );
      return reply.code(200).send({ tenants });
    },
  );

  typed.post(
    "/tenants",
    {
      schema: {
        tags: ["tenants"],
        summary: "Create a tenant and assign the caller as owner",
        security: [{ bearerAuth: [] }],
        body: CreateTenantBodySchema,
      },
    },
    async (request, reply) => {
      const tenant = await deps.repository.createTenant({
        userId: request.user!.id,
        slug: request.body.slug,
        name: request.body.name,
      });
      return reply.code(201).send({ tenant });
    },
  );
}
