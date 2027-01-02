import type { FastifyReply, FastifyRequest } from "fastify";

import type { RequestAuthenticator } from "../auth.js";
import type {
  ApiRepository,
  AuthenticatedUser,
  TenantRecord,
} from "../types.js";

declare module "fastify" {
  interface FastifyRequest {
    user: AuthenticatedUser | undefined;
    tenant: TenantRecord | undefined;
  }
}

export function createRequireAuth(authenticator: RequestAuthenticator) {
  return async function requireAuth(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const user = await authenticator.authenticate({
      headers: request.headers,
      url: request.url,
      method: request.method,
    });
    if (!user) {
      return reply
        .header("WWW-Authenticate", 'Bearer realm="chainmcp-api"')
        .code(401)
        .send({
          error: {
            code: "UNAUTHORIZED",
            message: "Valid Supabase bearer token required",
          },
        });
    }
    request.user = user;
  };
}

function tenantCanWrite(tenant: TenantRecord): boolean {
  return tenant.role === "owner" || tenant.role === "admin";
}

export function createRequireTenant(repository: ApiRepository) {
  return async function requireTenant(
    request: FastifyRequest<{ Params: { tenantSlug: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const user = request.user;
    if (!user) {
      return reply.code(401).send({
        error: {
          code: "UNAUTHORIZED",
          message: "Valid Supabase bearer token required",
        },
      });
    }

    let tenantSlug: string;
    try {
      tenantSlug = decodeURIComponent(request.params.tenantSlug);
    } catch {
      return reply.code(400).send({
        error: {
          code: "INVALID_REQUEST",
          message: "Invalid tenant slug encoding",
        },
      });
    }

    const tenant = await repository.findTenantForUser(user.id, tenantSlug);
    if (!tenant) {
      return reply.code(404).send({
        error: { code: "TENANT_NOT_FOUND", message: "Tenant not found" },
      });
    }

    if (request.method !== "GET" && !tenantCanWrite(tenant)) {
      return reply.code(403).send({
        error: {
          code: "TENANT_ROLE_FORBIDDEN",
          message: "Tenant membership does not allow write operations",
        },
      });
    }

    request.tenant = tenant;
  };
}
