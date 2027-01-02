import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

export async function registerMeRoutes(app: FastifyInstance): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/me",
    {
      schema: {
        tags: ["auth"],
        summary: "Return authenticated Supabase user",
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      return reply.code(200).send({ user: request.user });
    },
  );
}
