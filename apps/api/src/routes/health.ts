import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

export type HealthCheckFn = () => Promise<{
  readonly ok: boolean;
  readonly checks: Record<string, string>;
}>;

export async function registerHealthRoutes(
  app: FastifyInstance,
  healthCheck?: HealthCheckFn,
): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/health",
    {
      config: { rateLimit: false },
      schema: {
        tags: ["system"],
        summary: "Health and dependency readiness check",
      },
    },
    async (_request, reply) => {
      if (healthCheck) {
        const result = await healthCheck();
        return reply.code(result.ok ? 200 : 503).send({
          ok: result.ok,
          service: "chainmcp-api",
          checks: result.checks,
        });
      }
      return reply.code(200).send({ ok: true, service: "chainmcp-api" });
    },
  );

  typed.get(
    "/health/live",
    {
      config: { rateLimit: false },
      schema: {
        tags: ["system"],
        summary: "Dependency-free liveness probe",
      },
    },
    async (_request, reply) => {
      return reply.code(200).send({ ok: true, service: "chainmcp-api" });
    },
  );
}
