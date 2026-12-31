import { createHash, randomBytes } from "node:crypto";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import {
  RepositoryConflictError,
  RepositoryForbiddenError,
  RepositoryNotFoundError,
} from "../db.js";
import { paginateItems, PaginationQuerySchema } from "../pagination.js";
import {
  AcceptInviteBodySchema,
  CreateInviteBodySchema,
  CreateTenantBodySchema,
  InviteParamsSchema,
  MemberParamsSchema,
  TenantParamsSchema,
  UpdateMemberRoleBodySchema,
} from "../schemas.js";
import type { ApiRepository, TenantRecord } from "../types.js";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function sendRepoError(reply: FastifyReply, error: unknown) {
  if (error instanceof RepositoryNotFoundError) {
    return reply.code(404).send({
      error: { code: error.code, message: error.message },
    });
  }
  if (error instanceof RepositoryForbiddenError) {
    return reply.code(403).send({
      error: { code: error.code, message: error.message },
    });
  }
  if (error instanceof RepositoryConflictError) {
    return reply.code(409).send({
      error: { code: error.code, message: error.message },
    });
  }
  throw error;
}

async function resolveTenantOrReply(
  repository: ApiRepository,
  request: FastifyRequest,
  userId: string,
  tenantSlug: string,
  reply: FastifyReply,
): Promise<TenantRecord | undefined> {
  const tenant = await repository.findTenantForUser(userId, tenantSlug);
  if (!tenant) {
    await reply.code(404).send({
      error: { code: "TENANT_NOT_FOUND", message: "Organization not found" },
    });
    return undefined;
  }
  request.tenant = tenant;
  return tenant;
}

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
        summary: "List organizations for the authenticated user",
        security: [{ bearerAuth: [] }],
        querystring: PaginationQuerySchema,
      },
    },
    async (request, reply) => {
      const allTenants = await deps.repository.listTenantsForUser(
        request.user!.id,
      );
      const { items: tenants, pagination } = paginateItems(
        allTenants,
        request.query,
      );
      return reply.code(200).send({ tenants, pagination });
    },
  );

  typed.post(
    "/tenants",
    {
      schema: {
        tags: ["tenants"],
        summary: "Create an organization and assign the caller as owner",
        security: [{ bearerAuth: [] }],
        body: CreateTenantBodySchema,
      },
    },
    async (request, reply) => {
      const tenant = await deps.repository.createTenant({
        userId: request.user!.id,
        email: request.user!.email,
        slug: request.body.slug,
        name: request.body.name,
      });
      request.tenant = tenant;
      return reply.code(201).send({ tenant });
    },
  );

  typed.get(
    "/tenants/:tenantSlug/members",
    {
      schema: {
        tags: ["tenants"],
        summary:
          "List organization members (and pending invites for owners/admins)",
        security: [{ bearerAuth: [] }],
        params: TenantParamsSchema,
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const tenant = await resolveTenantOrReply(
        deps.repository,
        request,
        userId,
        request.params.tenantSlug,
        reply,
      );
      if (!tenant) return;

      const members = await deps.repository.listTenantMembers(
        userId,
        tenant.id,
      );
      const canManageInvites =
        tenant.role === "owner" || tenant.role === "admin";
      const invites = canManageInvites
        ? await deps.repository.listPendingInvites(userId, tenant.id)
        : [];
      return reply.code(200).send({ members, invites });
    },
  );

  typed.patch(
    "/tenants/:tenantSlug/members/:memberId",
    {
      schema: {
        tags: ["tenants"],
        summary: "Change an organization member's role (owner only)",
        security: [{ bearerAuth: [] }],
        params: MemberParamsSchema,
        body: UpdateMemberRoleBodySchema,
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const tenant = await resolveTenantOrReply(
        deps.repository,
        request,
        userId,
        request.params.tenantSlug,
        reply,
      );
      if (!tenant) return;

      if (tenant.role !== "owner") {
        return reply.code(403).send({
          error: {
            code: "TENANT_ROLE_FORBIDDEN",
            message: "Only organization owners can change member roles",
          },
        });
      }

      try {
        const member = await deps.repository.updateTenantMemberRole({
          userId,
          tenantId: tenant.id,
          memberId: request.params.memberId,
          role: request.body.role,
        });
        return reply.code(200).send({ member });
      } catch (error) {
        return sendRepoError(reply, error);
      }
    },
  );

  typed.delete(
    "/tenants/:tenantSlug/members/:memberId",
    {
      schema: {
        tags: ["tenants"],
        summary:
          "Remove an organization member (or leave the organization yourself)",
        security: [{ bearerAuth: [] }],
        params: MemberParamsSchema,
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const tenant = await resolveTenantOrReply(
        deps.repository,
        request,
        userId,
        request.params.tenantSlug,
        reply,
      );
      if (!tenant) return;

      const members = await deps.repository.listTenantMembers(
        userId,
        tenant.id,
      );
      const target = members.find((m) => m.id === request.params.memberId);
      if (!target) {
        return reply.code(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Organization member not found",
          },
        });
      }

      const isSelf = target.userId === userId;
      const canRemove =
        isSelf ||
        tenant.role === "owner" ||
        (tenant.role === "admin" && target.role === "member");
      if (!canRemove) {
        return reply.code(403).send({
          error: {
            code: "TENANT_ROLE_FORBIDDEN",
            message: "Your role does not allow removing this member",
          },
        });
      }

      try {
        const removed = await deps.repository.removeTenantMember({
          userId,
          tenantId: tenant.id,
          memberId: request.params.memberId,
        });
        if (!removed) {
          return reply.code(404).send({
            error: {
              code: "NOT_FOUND",
              message: "Organization member not found",
            },
          });
        }
        return reply.code(200).send({ removed: true });
      } catch (error) {
        return sendRepoError(reply, error);
      }
    },
  );

  typed.post(
    "/tenants/:tenantSlug/invites",
    {
      schema: {
        tags: ["tenants"],
        summary: "Create a 7-day invite link for an organization member",
        security: [{ bearerAuth: [] }],
        params: TenantParamsSchema,
        body: CreateInviteBodySchema,
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const tenant = await resolveTenantOrReply(
        deps.repository,
        request,
        userId,
        request.params.tenantSlug,
        reply,
      );
      if (!tenant) return;

      if (tenant.role !== "owner" && tenant.role !== "admin") {
        return reply.code(403).send({
          error: {
            code: "TENANT_ROLE_FORBIDDEN",
            message: "Only owners and admins can invite members",
          },
        });
      }
      if (request.body.role === "admin" && tenant.role !== "owner") {
        return reply.code(403).send({
          error: {
            code: "TENANT_ROLE_FORBIDDEN",
            message: "Only organization owners can invite admins",
          },
        });
      }

      const rawToken = randomBytes(32).toString("base64url");
      const tokenHash = hashInviteToken(rawToken);
      const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();

      try {
        const invite = await deps.repository.createTenantInvite({
          userId,
          tenantId: tenant.id,
          email: request.body.email.trim().toLowerCase(),
          role: request.body.role,
          tokenHash,
          expiresAt,
        });
        return reply.code(201).send({ invite, token: rawToken });
      } catch (error) {
        return sendRepoError(reply, error);
      }
    },
  );

  typed.delete(
    "/tenants/:tenantSlug/invites/:inviteId",
    {
      schema: {
        tags: ["tenants"],
        summary: "Revoke a pending organization invite",
        security: [{ bearerAuth: [] }],
        params: InviteParamsSchema,
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const tenant = await resolveTenantOrReply(
        deps.repository,
        request,
        userId,
        request.params.tenantSlug,
        reply,
      );
      if (!tenant) return;

      if (tenant.role !== "owner" && tenant.role !== "admin") {
        return reply.code(403).send({
          error: {
            code: "TENANT_ROLE_FORBIDDEN",
            message: "Only owners and admins can revoke invites",
          },
        });
      }

      const revoked = await deps.repository.revokeTenantInvite({
        userId,
        tenantId: tenant.id,
        inviteId: request.params.inviteId,
      });
      if (!revoked) {
        return reply.code(404).send({
          error: { code: "NOT_FOUND", message: "Pending invite not found" },
        });
      }
      return reply.code(200).send({ revoked: true });
    },
  );

  typed.post(
    "/invites/accept",
    {
      schema: {
        tags: ["tenants"],
        summary: "Accept an organization invite using its one-time token",
        security: [{ bearerAuth: [] }],
        body: AcceptInviteBodySchema,
      },
    },
    async (request, reply) => {
      const email = request.user!.email?.trim().toLowerCase();
      if (!email) {
        return reply.code(400).send({
          error: {
            code: "EMAIL_REQUIRED",
            message: "Authenticated account must include a verified email",
          },
        });
      }
      try {
        const result = await deps.repository.acceptTenantInvite({
          userId: request.user!.id,
          email,
          tokenHash: hashInviteToken(request.body.token),
        });
        return reply.code(200).send(result);
      } catch (error) {
        return sendRepoError(reply, error);
      }
    },
  );
}
