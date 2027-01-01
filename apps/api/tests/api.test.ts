import { createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";

import {
  buildApp,
  CORRELATION_ID_HEADER,
  createAuthenticatorFromVerifier,
  createSupabaseAuthenticator,
  createUnconfiguredAuthenticator,
  getCorrelationId,
  getRequestId,
  inferDatabaseSsl,
  loadApiConfig,
  RepositoryConflictError,
  RepositoryForbiddenError,
  RepositoryNotFoundError,
  REQUEST_ID_HEADER,
  resolveBundleDestination,
  resolveCorrelationId,
  resolveRequestId,
  SAFE_CORRELATION_ID_RE,
  stripSslQueryParams,
  type ApiRepository,
  type BundleRecord,
  type BundleRevisionRecord,
  type ContractRecord,
  type ContractRevisionRecord,
  type RequestAuthenticator,
  type TenantInviteRecord,
  type TenantMemberRecord,
  type TenantRecord,
  type TenantRole,
} from "../src/index.js";

const USER_A = "11111111-1111-4111-8111-111111111111";
const API_DOCKERFILE_URL = new URL("../Dockerfile", import.meta.url);

function signTestRs256(
  payload: Record<string, unknown>,
  privateKey: KeyObject,
  kid: string,
): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid }),
  ).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${body}`);
  const signature = signer.sign(privateKey).toString("base64url");
  return `${header}.${body}.${signature}`;
}
const USER_B = "22222222-2222-4222-8222-222222222222";

const PETSTORE_SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Petstore Test", version: "1.0.0" },
  paths: {
    "/pets": {
      get: {
        operationId: "listPets",
        summary: "List pets",
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": { schema: { type: "object" } },
            },
          },
        },
      },
      post: {
        operationId: "createPet",
        summary: "Create a pet",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { name: { type: "string" } },
                required: ["name"],
              },
            },
          },
        },
        responses: {
          "201": {
            description: "created",
            content: {
              "application/json": { schema: { type: "object" } },
            },
          },
        },
      },
    },
  },
});

const BILLING_SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Billing Test", version: "1.0.0" },
  paths: {
    "/invoices": {
      get: {
        operationId: "listInvoices",
        summary: "List invoices",
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": { schema: { type: "object" } },
            },
          },
        },
      },
    },
  },
});

function createMemoryRepository(): ApiRepository {
  let seq = 1;
  const tenants: Array<TenantRecord & { ownerId: string }> = [];
  const memberships: Array<TenantMemberRecord> = [];
  const invites: Array<TenantInviteRecord & { tokenHash: string }> = [];
  const contracts: ContractRecord[] = [];
  const contractRevisions: ContractRevisionRecord[] = [];
  const bundles: BundleRecord[] = [];
  const bundleRevisions: BundleRevisionRecord[] = [];

  return {
    async listTenantsForUser(userId) {
      const result: TenantRecord[] = [];
      for (const m of memberships) {
        if (m.userId !== userId) continue;
        const tenant = tenants.find((t) => t.id === m.tenantId);
        if (tenant) {
          result.push({ ...tenant, role: m.role });
        }
      }
      return result;
    },
    async findTenantForUser(userId, slug) {
      const tenant = tenants.find((t) => t.slug === slug);
      if (!tenant) return undefined;
      const member = memberships.find(
        (m) => m.tenantId === tenant.id && m.userId === userId,
      );
      return member ? { ...tenant, role: member.role } : undefined;
    },
    async createTenant({ userId, email, slug, name }) {
      if (tenants.some((t) => t.slug === slug)) {
        throw new RepositoryConflictError(
          `Tenant slug '${slug}' is already taken`,
        );
      }
      const now = new Date().toISOString();
      const tenant = {
        id: seq++,
        slug,
        name,
        role: "owner" as const,
        ownerId: userId,
        createdAt: now,
        updatedAt: now,
      };
      tenants.push(tenant);
      memberships.push({
        id: seq++,
        tenantId: tenant.id,
        userId,
        ...(email ? { email: email.toLowerCase() } : {}),
        role: "owner",
        createdAt: now,
      });
      return tenant;
    },
    async listTenantMembers(_userId, tenantId) {
      return memberships.filter((m) => m.tenantId === tenantId);
    },
    async updateTenantMemberRole({ tenantId, memberId, role }) {
      const idx = memberships.findIndex(
        (m) => m.tenantId === tenantId && m.id === memberId,
      );
      const target = memberships[idx];
      if (!target) {
        throw new RepositoryNotFoundError("Organization member not found");
      }
      if (target.role === "owner" && role !== "owner") {
        const owners = memberships.filter(
          (m) => m.tenantId === tenantId && m.role === "owner",
        );
        if (owners.length <= 1) {
          throw new RepositoryConflictError(
            "Cannot demote the last owner of an organization",
          );
        }
      }
      const updated: TenantMemberRecord = {
        ...target,
        role: role as TenantRole,
      };
      memberships[idx] = updated;
      return updated;
    },
    async removeTenantMember({ tenantId, memberId }) {
      const idx = memberships.findIndex(
        (m) => m.tenantId === tenantId && m.id === memberId,
      );
      const target = memberships[idx];
      if (!target) return false;
      if (target.role === "owner") {
        const owners = memberships.filter(
          (m) => m.tenantId === tenantId && m.role === "owner",
        );
        if (owners.length <= 1) {
          throw new RepositoryConflictError(
            "Cannot remove the last owner of an organization",
          );
        }
      }
      memberships.splice(idx, 1);
      return true;
    },
    async listPendingInvites(_userId, tenantId) {
      return invites
        .filter(
          (i) =>
            i.tenantId === tenantId &&
            !i.acceptedAt &&
            !i.revokedAt &&
            new Date(i.expiresAt).getTime() > Date.now(),
        )
        .map((invite) => ({
          id: invite.id,
          tenantId: invite.tenantId,
          email: invite.email,
          role: invite.role,
          invitedBy: invite.invitedBy,
          expiresAt: invite.expiresAt,
          ...(invite.acceptedAt ? { acceptedAt: invite.acceptedAt } : {}),
          ...(invite.revokedAt ? { revokedAt: invite.revokedAt } : {}),
          createdAt: invite.createdAt,
        }));
    },
    async createTenantInvite({
      userId,
      tenantId,
      email,
      role,
      tokenHash,
      expiresAt,
    }) {
      const normalized = email.trim().toLowerCase();
      for (let index = 0; index < invites.length; index += 1) {
        const existing = invites[index]!;
        if (
          existing.tenantId === tenantId &&
          existing.email.toLowerCase() === normalized &&
          !existing.acceptedAt &&
          !existing.revokedAt &&
          new Date(existing.expiresAt).getTime() <= Date.now()
        ) {
          invites[index] = {
            ...existing,
            revokedAt: new Date().toISOString(),
          };
        }
      }
      if (
        memberships.some(
          (m) =>
            m.tenantId === tenantId && m.email?.toLowerCase() === normalized,
        )
      ) {
        throw new RepositoryConflictError(
          `${normalized} is already a member of this organization`,
        );
      }
      if (
        invites.some(
          (i) =>
            i.tenantId === tenantId &&
            i.email.toLowerCase() === normalized &&
            !i.acceptedAt &&
            !i.revokedAt,
        )
      ) {
        throw new RepositoryConflictError(
          `A pending invite already exists for ${normalized}`,
        );
      }
      const record = {
        id: seq++,
        tenantId,
        email: normalized,
        role,
        tokenHash,
        invitedBy: userId,
        expiresAt,
        createdAt: new Date().toISOString(),
      };
      invites.push(record);
      return {
        id: record.id,
        tenantId: record.tenantId,
        email: record.email,
        role: record.role,
        invitedBy: record.invitedBy,
        expiresAt: record.expiresAt,
        createdAt: record.createdAt,
      };
    },
    async revokeTenantInvite({ tenantId, inviteId }) {
      const idx = invites.findIndex(
        (i) =>
          i.tenantId === tenantId &&
          i.id === inviteId &&
          !i.acceptedAt &&
          !i.revokedAt,
      );
      if (idx === -1) return false;
      invites[idx] = { ...invites[idx]!, revokedAt: new Date().toISOString() };
      return true;
    },
    async acceptTenantInvite({ userId, email, tokenHash }) {
      const idx = invites.findIndex((i) => i.tokenHash === tokenHash);
      const invite = invites[idx];
      if (!invite) {
        throw new RepositoryNotFoundError("Invite not found or invalid");
      }
      if (invite.revokedAt) {
        throw new RepositoryConflictError("This invite has been revoked");
      }
      if (invite.acceptedAt) {
        throw new RepositoryConflictError(
          "This invite has already been accepted",
        );
      }
      if (new Date(invite.expiresAt).getTime() <= Date.now()) {
        throw new RepositoryConflictError("This invite has expired");
      }
      if (invite.email.toLowerCase() !== email.trim().toLowerCase()) {
        throw new RepositoryForbiddenError(
          "This invite was issued for a different email address",
        );
      }
      const tenant = tenants.find((t) => t.id === invite.tenantId)!;
      const now = new Date().toISOString();
      let member = memberships.find(
        (m) => m.tenantId === tenant.id && m.userId === userId,
      );
      if (!member) {
        member = {
          id: seq++,
          tenantId: tenant.id,
          userId,
          email: email.trim().toLowerCase(),
          role: invite.role,
          createdAt: now,
        };
        memberships.push(member);
      }
      invites[idx] = { ...invite, acceptedAt: now };
      return { tenant: { ...tenant, role: member.role }, member };
    },
    async listContracts(_userId, tenantId) {
      return contracts
        .filter((c) => c.tenantId === tenantId)
        .map((contract) => ({
          ...contract,
          latestRevision: contractRevisions
            .filter((r) => r.contractId === contract.id)
            .at(-1),
        }));
    },
    async getContract(_userId, tenantId, name) {
      const contract = contracts.find(
        (c) => c.tenantId === tenantId && c.name === name,
      );
      if (!contract) return undefined;
      const revisions = contractRevisions
        .filter((r) => r.contractId === contract.id)
        .reverse();
      return {
        contract: { ...contract, latestRevision: revisions[0] },
        revisions,
      };
    },
    async upsertContractRevision(input) {
      const now = new Date().toISOString();
      let contract = contracts.find(
        (c) => c.tenantId === input.tenantId && c.name === input.name,
      );
      if (!contract) {
        contract = {
          id: seq++,
          tenantId: input.tenantId,
          name: input.name,
          description: input.description,
          baseUrl: input.baseUrl,
          allowedHosts: [...input.allowedHosts],
          allowInsecureHttp: input.allowInsecureHttp,
          createdAt: now,
          updatedAt: now,
        };
        contracts.push(contract);
      }
      let revision = contractRevisions.find(
        (r) =>
          r.contractId === contract!.id &&
          r.revisionHash === input.revisionHash,
      );
      if (!revision) {
        revision = {
          id: seq++,
          contractId: contract.id,
          revisionHash: input.revisionHash,
          specContent: input.specContent,
          sourceKind: input.sourceKind,
          strict: input.strict,
          toolCount: input.toolCount,
          toolsSummary: [...input.toolsSummary],
          diagnostics: [...input.diagnostics],
          createdAt: now,
        };
        contractRevisions.push(revision);
      }
      return { contract: { ...contract, latestRevision: revision }, revision };
    },
    async updateContract(input) {
      const idx = contracts.findIndex(
        (c) => c.tenantId === input.tenantId && c.name === input.currentName,
      );
      if (idx === -1) {
        throw new RepositoryNotFoundError(
          `Contract '${input.currentName}' not found`,
        );
      }
      if (
        input.name !== undefined &&
        input.name !== input.currentName &&
        contracts.some(
          (c) => c.tenantId === input.tenantId && c.name === input.name,
        )
      ) {
        throw new RepositoryConflictError(
          `Contract name '${input.name}' is already taken`,
        );
      }
      const existing = contracts[idx]!;
      const updated: ContractRecord = {
        ...existing,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined
          ? { description: input.description ?? undefined }
          : {}),
        ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
        ...(input.allowedHosts !== undefined
          ? { allowedHosts: [...input.allowedHosts] }
          : {}),
        ...(input.allowInsecureHttp !== undefined
          ? { allowInsecureHttp: input.allowInsecureHttp }
          : {}),
        updatedAt: new Date().toISOString(),
      };
      contracts[idx] = updated;
      const latestRevision = contractRevisions
        .filter((r) => r.contractId === updated.id)
        .at(-1);
      return { ...updated, latestRevision };
    },
    async deleteContract({ tenantId, name }) {
      const idx = contracts.findIndex(
        (c) => c.tenantId === tenantId && c.name === name,
      );
      if (idx === -1) return false;
      const [removed] = contracts.splice(idx, 1);
      for (let i = contractRevisions.length - 1; i >= 0; i--) {
        if (contractRevisions[i]!.contractId === removed!.id) {
          contractRevisions.splice(i, 1);
        }
      }
      return true;
    },
    async deleteContractRevision({ tenantId, name, revisionHash }) {
      const contract = contracts.find(
        (c) => c.tenantId === tenantId && c.name === name,
      );
      if (!contract) return false;
      const idx = contractRevisions.findIndex(
        (r) => r.contractId === contract.id && r.revisionHash === revisionHash,
      );
      if (idx === -1) return false;
      contractRevisions.splice(idx, 1);
      return true;
    },
    async findBundlesReferencingContract({
      tenantId,
      contractName,
      revisionHash,
    }) {
      const refs = new Set<string>();
      for (const bundle of bundles) {
        if (bundle.tenantId !== tenantId) continue;
        for (const rev of bundleRevisions) {
          if (rev.bundleId !== bundle.id) continue;
          const matches = rev.definition.tools.some(
            (t) =>
              t.contract === contractName &&
              (revisionHash === undefined || t.revisionId === revisionHash),
          );
          if (matches) refs.add(bundle.slug);
        }
      }
      return [...refs].sort();
    },
    async listBundles(_userId, tenantId) {
      return bundles
        .filter((b) => b.tenantId === tenantId)
        .map((bundle) => ({
          ...bundle,
          latestRevision: bundleRevisions
            .filter((r) => r.bundleId === bundle.id)
            .at(-1),
        }));
    },
    async getBundle(_userId, tenantId, slug) {
      const bundle = bundles.find(
        (b) => b.tenantId === tenantId && b.slug === slug,
      );
      if (!bundle) return undefined;
      const revisions = bundleRevisions
        .filter((r) => r.bundleId === bundle.id)
        .reverse();
      return {
        bundle: { ...bundle, latestRevision: revisions[0] },
        revisions,
      };
    },
    async upsertBundleRevision(input) {
      const now = new Date().toISOString();
      let bundle = bundles.find(
        (b) => b.tenantId === input.tenantId && b.slug === input.slug,
      );
      if (!bundle) {
        bundle = {
          id: seq++,
          tenantId: input.tenantId,
          slug: input.slug,
          name: input.name,
          description: input.description,
          maxTools: input.maxTools,
          transport: input.transport,
          createdAt: now,
          updatedAt: now,
        };
        bundles.push(bundle);
      } else {
        bundle = {
          ...bundle,
          name: input.name,
          description: input.description,
          maxTools: input.maxTools,
          transport: input.transport,
          updatedAt: now,
        };
        const idx = bundles.findIndex((b) => b.id === bundle!.id);
        if (idx >= 0) bundles[idx] = bundle;
      }
      let revision = bundleRevisions.find(
        (r) =>
          r.bundleId === bundle!.id && r.revisionHash === input.revisionHash,
      );
      if (!revision) {
        revision = {
          id: seq++,
          bundleId: bundle.id,
          revisionHash: input.revisionHash,
          definition: input.definition,
          toolCount: input.toolCount,
          requiredScopes: [...input.requiredScopes],
          createdAt: now,
        };
        bundleRevisions.push(revision);
      }
      return { bundle: { ...bundle, latestRevision: revision }, revision };
    },
    async updateBundle(input) {
      const idx = bundles.findIndex(
        (b) => b.tenantId === input.tenantId && b.slug === input.currentSlug,
      );
      if (idx === -1) {
        throw new RepositoryNotFoundError(
          `Bundle '${input.currentSlug}' not found`,
        );
      }
      if (
        input.slug !== undefined &&
        input.slug !== input.currentSlug &&
        bundles.some(
          (b) => b.tenantId === input.tenantId && b.slug === input.slug,
        )
      ) {
        throw new RepositoryConflictError(
          `Bundle slug '${input.slug}' is already taken`,
        );
      }
      const existing = bundles[idx]!;
      const updated: BundleRecord = {
        ...existing,
        ...(input.slug !== undefined ? { slug: input.slug } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined
          ? { description: input.description ?? undefined }
          : {}),
        ...(input.maxTools !== undefined ? { maxTools: input.maxTools } : {}),
        ...(input.transport !== undefined
          ? { transport: input.transport }
          : {}),
        updatedAt: new Date().toISOString(),
      };
      bundles[idx] = updated;
      const latestRevision = bundleRevisions
        .filter((r) => r.bundleId === updated.id)
        .at(-1);
      return { ...updated, latestRevision };
    },
    async deleteBundle({ tenantId, slug }) {
      const idx = bundles.findIndex(
        (b) => b.tenantId === tenantId && b.slug === slug,
      );
      if (idx === -1) return false;
      const [removed] = bundles.splice(idx, 1);
      for (let i = bundleRevisions.length - 1; i >= 0; i--) {
        if (bundleRevisions[i]!.bundleId === removed!.id) {
          bundleRevisions.splice(i, 1);
        }
      }
      return true;
    },
  };
}

function createFakeAuth(): RequestAuthenticator {
  const tokens = new Map([
    ["token-a", USER_A],
    ["token-b", USER_B],
  ]);
  return {
    async authenticate(request) {
      const raw = request.headers.authorization;
      const auth = Array.isArray(raw) ? (raw[0] ?? "") : (raw ?? "");
      const match = auth.match(/^Bearer\s+(.+)$/i);
      const userId = match ? tokens.get(match[1]!) : undefined;
      return userId ? { id: userId } : undefined;
    },
  };
}

function listZipEntryNames(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const names: string[] = [];
  let offset = 0;
  while (offset + 30 <= bytes.byteLength) {
    const signature = view.getUint32(offset, true);
    if (signature !== 0x04034b50) break;
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    names.push(decoder.decode(bytes.subarray(nameStart, nameStart + nameLen)));
    offset = nameStart + nameLen + extraLen + compressedSize;
  }
  return names;
}

describe("@chainmcp/api Fastify vertical slice", () => {
  it("exposes /api/v1/health publicly and fails closed on protected routes", async () => {
    const app = await buildApp({
      repository: createMemoryRepository(),
      authenticator: createFakeAuth(),
      allowedOrigins: ["http://localhost:3000"],
      generatorVersion: "0.12.0",
    });

    try {
      const health = await app.inject({
        method: "GET",
        url: "/api/v1/health",
      });
      expect(health.statusCode).toBe(200);
      expect(health.headers["x-content-type-options"]).toBe("nosniff");
      expect(health.headers["content-security-policy"]).toBeTruthy();
      expect(health.json()).toEqual({ ok: true, service: "chainmcp-api" });

      const unauth = await app.inject({
        method: "GET",
        url: "/api/v1/me",
      });
      expect(unauth.statusCode).toBe(401);

      const badOrigin = await app.inject({
        method: "GET",
        url: "/api/v1/health",
        headers: { origin: "https://evil.example" },
      });
      expect(badOrigin.statusCode).toBe(403);

      const preflight = await app.inject({
        method: "OPTIONS",
        url: "/api/v1/tenants",
        headers: {
          origin: "http://localhost:3000",
          "access-control-request-method": "POST",
        },
      });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers["access-control-allow-origin"]).toBe(
        "http://localhost:3000",
      );
      expect(preflight.headers["access-control-allow-methods"]).toContain(
        "POST",
      );

      const allowedOrigin = await app.inject({
        method: "GET",
        url: "/api/v1/me",
        headers: {
          authorization: "Bearer token-a",
          origin: "http://localhost:3000",
        },
      });
      expect(allowedOrigin.statusCode).toBe(200);
      expect(allowedOrigin.headers["access-control-allow-origin"]).toBe(
        "http://localhost:3000",
      );
      expect(allowedOrigin.headers["access-control-expose-headers"]).toBe(
        "Content-Disposition, X-Correlation-ID, X-Request-ID",
      );
      expect(allowedOrigin.json()).toEqual({ user: { id: USER_A } });
    } finally {
      await app.close();
    }
  });

  it("isolates tenants, compiles contracts, enforces bundle guardrails, and exports zip", async () => {
    const app = await buildApp({
      repository: createMemoryRepository(),
      authenticator: createFakeAuth(),
    });

    try {
      // User A creates tenant
      const createTenantRes = await app.inject({
        method: "POST",
        url: "/api/v1/tenants",
        headers: { authorization: "Bearer token-a" },
        payload: { slug: "acme", name: "Acme" },
      });
      expect(createTenantRes.statusCode).toBe(201);

      // User B cannot read User A's tenant
      const crossTenant = await app.inject({
        method: "GET",
        url: "/api/v1/tenants/acme/contracts",
        headers: { authorization: "Bearer token-b" },
      });
      expect(crossTenant.statusCode).toBe(404);

      // Invalid contract rejected with compiler diagnostics
      const badSpec = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/contracts",
        headers: { authorization: "Bearer token-a" },
        payload: {
          name: "broken",
          baseUrl: "https://api.example.com",
          allowedHosts: ["api.example.com"],
          specContent: "{ not valid openapi",
        },
      });
      expect(badSpec.statusCode).toBe(422);

      // HTTP baseUrl without allowInsecureHttp fails
      const insecureHttp = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/contracts",
        headers: { authorization: "Bearer token-a" },
        payload: {
          name: "petstore",
          baseUrl: "http://api.example.com",
          allowedHosts: ["api.example.com"],
          specContent: PETSTORE_SPEC,
        },
      });
      expect(insecureHttp.statusCode).toBe(400);

      // Valid petstore contract compiled and saved
      const petstoreRes = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/contracts",
        headers: { authorization: "Bearer token-a" },
        payload: {
          name: "petstore",
          baseUrl: "https://api.example.com",
          allowedHosts: ["api.example.com"],
          specContent: PETSTORE_SPEC,
        },
      });
      expect(petstoreRes.statusCode).toBe(201);
      const petstoreJson = petstoreRes.json<{
        revision: { toolCount: number; toolsSummary: Array<{ name: string }> };
      }>();
      expect(petstoreJson.revision.toolCount).toBe(2);

      // OpenAPI specs that declare credential header parameters are normalized
      // to security schemes instead of failing compilation.
      const authHeaderSpec = JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Auth Header Test", version: "1.0.0" },
        paths: {
          "/items": {
            get: {
              operationId: "listItems",
              parameters: [
                {
                  name: "Authorization",
                  in: "header",
                  schema: { type: "string" },
                },
                {
                  name: "X-API-Key",
                  in: "header",
                  schema: { type: "string" },
                },
                {
                  name: "Idempotency-Key",
                  in: "header",
                  schema: { type: "string" },
                },
              ],
              responses: { "200": { description: "ok" } },
            },
          },
        },
        components: {
          securitySchemes: {
            BearerAuth: { type: "http", scheme: "bearer" },
            ApiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" },
          },
        },
      });
      const authHeaderRes = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/contracts",
        headers: { authorization: "Bearer token-a" },
        payload: {
          name: "auth-header",
          baseUrl: "https://api.example.com",
          allowedHosts: ["api.example.com"],
          specContent: authHeaderSpec,
          strict: true,
          sourceKind: "upload",
        },
      });
      expect(authHeaderRes.statusCode).toBe(201);
      const authHeaderJson = authHeaderRes.json<{
        revision: { toolCount: number; toolsSummary: Array<{ name: string }> };
      }>();
      expect(authHeaderJson.revision.toolCount).toBe(1);
      expect(
        authHeaderJson.revision.toolsSummary.map((tool) => tool.name),
      ).toEqual(["listItems"]);

      // Disjoint billing contract saved to verify allowlist intersection guardrail
      const billingRes = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/contracts",
        headers: { authorization: "Bearer token-a" },
        payload: {
          name: "billing",
          baseUrl: "https://billing.other.com",
          allowedHosts: ["billing.other.com"],
          specContent: BILLING_SPEC,
        },
      });
      expect(billingRes.statusCode).toBe(201);

      // Reject caching on mutation tool
      const cacheMutation = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/bundles",
        headers: { authorization: "Bearer token-a" },
        payload: {
          slug: "bad-cache",
          name: "Bad Cache",
          tools: [
            {
              contract: "petstore",
              tool: "createPet",
              cache: { ttlSeconds: 60 },
            },
          ],
        },
      });
      expect(cacheMutation.statusCode).toBe(400);
      expect(cacheMutation.json()).toMatchObject({
        error: { code: "MUTATION_CACHE_FORBIDDEN" },
      });

      // Reject disjoint allowedHosts across contracts
      const disjoint = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/bundles",
        headers: { authorization: "Bearer token-a" },
        payload: {
          slug: "disjoint",
          name: "Disjoint",
          tools: [
            { contract: "petstore", tool: "listPets" },
            { contract: "billing", tool: "listInvoices" },
          ],
        },
      });
      expect(disjoint.statusCode).toBe(400);
      expect(disjoint.json()).toMatchObject({
        error: { code: "ALLOWLIST_INTERSECTION_EMPTY" },
      });

      // Create valid bundle
      const bundleRes = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/bundles",
        headers: { authorization: "Bearer token-a" },
        payload: {
          slug: "starter",
          name: "Starter",
          transport: "http",
          tools: [{ contract: "petstore", tool: "listPets" }],
        },
      });
      expect(bundleRes.statusCode).toBe(201);

      // Export standalone zip archive
      const exportRes = await app.inject({
        method: "GET",
        url: "/api/v1/tenants/acme/bundles/starter/export?transport=http",
        headers: { authorization: "Bearer token-a" },
      });
      expect(exportRes.statusCode).toBe(200);
      expect(exportRes.headers["content-type"]).toBe("application/zip");
      const zipBytes = new Uint8Array(exportRes.rawPayload);
      // PK\x03\x04 local file header magic
      expect(Array.from(zipBytes.subarray(0, 4))).toEqual([
        0x50, 0x4b, 0x03, 0x04,
      ]);

      const entryNames = listZipEntryNames(zipBytes);
      expect(entryNames.some((n) => n.endsWith("/package.json"))).toBe(true);
      expect(entryNames.some((n) => n.endsWith("/descriptors.json"))).toBe(
        true,
      );
      expect(entryNames.some((n) => n.endsWith("/compiled-tools.json"))).toBe(
        true,
      );
      expect(
        entryNames.some((n) => n.endsWith("/chainmcp.manifest.json")),
      ).toBe(true);
      expect(entryNames.some((n) => n.endsWith("/chainmcp.config.yaml"))).toBe(
        true,
      );
      expect(entryNames.some((n) => n.endsWith("/Dockerfile"))).toBe(true);
      expect(entryNames.some((n) => n.endsWith("/.env.example"))).toBe(true);
      expect(
        entryNames.some((n) => n.includes("/spec/sources/petstore--")),
      ).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("preserves an explicitly allowed HTTP contract destination for bundle export", () => {
    const policy = resolveBundleDestination([
      {
        id: 1,
        tenantId: 1,
        name: "local",
        baseUrl: "http://localhost:8080/api",
        allowedHosts: ["localhost"],
        allowInsecureHttp: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    expect(policy).toEqual({
      baseUrl: "http://localhost:8080/api",
      allowedHosts: ["localhost"],
      allowInsecureHttp: true,
    });
  });

  it("rejects malformed destination policies and trailing-hyphen slugs", async () => {
    const app = await buildApp({
      repository: createMemoryRepository(),
      authenticator: createFakeAuth(),
    });

    try {
      const invalidSlug = await app.inject({
        method: "POST",
        url: "/api/v1/tenants",
        headers: { authorization: "Bearer token-a" },
        payload: { slug: "acme-", name: "Acme" },
      });
      expect(invalidSlug.statusCode).toBe(400);

      const created = await app.inject({
        method: "POST",
        url: "/api/v1/tenants",
        headers: { authorization: "Bearer token-a" },
        payload: { slug: "acme", name: "Acme" },
      });
      expect(created.statusCode).toBe(201);

      const malformedHost = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/contracts",
        headers: { authorization: "Bearer token-a" },
        payload: {
          name: "petstore",
          baseUrl: "https://foo..bar",
          allowedHosts: ["foo..bar"],
          specContent: PETSTORE_SPEC,
        },
      });
      expect(malformedHost.statusCode).toBe(400);
      expect(malformedHost.json()).toMatchObject({
        error: { code: "DESTINATION_INVALID" },
      });

      const queryBaseUrl = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/contracts",
        headers: { authorization: "Bearer token-a" },
        payload: {
          name: "petstore",
          baseUrl: "https://api.example.com?tenant=acme",
          allowedHosts: ["api.example.com"],
          specContent: PETSTORE_SPEC,
        },
      });
      expect(queryBaseUrl.statusCode).toBe(400);
      expect(queryBaseUrl.json()).toMatchObject({
        error: { code: "DESTINATION_INVALID" },
      });
    } finally {
      await app.close();
    }
  });

  it("rejects bundles whose source contracts target different base URLs", async () => {
    const app = await buildApp({
      repository: createMemoryRepository(),
      authenticator: createFakeAuth(),
    });

    try {
      const created = await app.inject({
        method: "POST",
        url: "/api/v1/tenants",
        headers: { authorization: "Bearer token-a" },
        payload: { slug: "acme", name: "Acme" },
      });
      expect(created.statusCode).toBe(201);

      for (const contract of [
        {
          name: "pets",
          baseUrl: "https://a.example.com",
          allowedHosts: ["a.example.com", "shared.example.com"],
          specContent: PETSTORE_SPEC,
        },
        {
          name: "billing",
          baseUrl: "https://b.example.com",
          allowedHosts: ["b.example.com", "shared.example.com"],
          specContent: BILLING_SPEC,
        },
      ]) {
        const response = await app.inject({
          method: "POST",
          url: "/api/v1/tenants/acme/contracts",
          headers: { authorization: "Bearer token-a" },
          payload: contract,
        });
        expect(response.statusCode).toBe(201);
      }

      const bundle = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/bundles",
        headers: { authorization: "Bearer token-a" },
        payload: {
          slug: "mixed",
          name: "Mixed",
          tools: [
            { contract: "pets", tool: "listPets" },
            { contract: "billing", tool: "listInvoices" },
          ],
        },
      });
      expect(bundle.statusCode).toBe(400);
      expect(bundle.json()).toMatchObject({
        error: { code: "BUNDLE_DESTINATION_MISMATCH" },
      });
    } finally {
      await app.close();
    }
  });

  it("allows tenant reads but rejects writes for member roles", async () => {
    const base = createMemoryRepository();
    await base.createTenant({
      userId: USER_A,
      slug: "acme",
      name: "Acme",
    });
    const memberRepository: ApiRepository = {
      ...base,
      async findTenantForUser(userId, slug) {
        const tenant = await base.findTenantForUser(userId, slug);
        return tenant ? { ...tenant, role: "member" } : undefined;
      },
    };
    const app = await buildApp({
      repository: memberRepository,
      authenticator: createFakeAuth(),
    });

    try {
      const list = await app.inject({
        method: "GET",
        url: "/api/v1/tenants/acme/contracts",
        headers: { authorization: "Bearer token-a" },
      });
      expect(list.statusCode).toBe(200);

      const create = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/contracts",
        headers: { authorization: "Bearer token-a" },
        payload: {
          name: "petstore",
          baseUrl: "https://api.example.com",
          allowedHosts: ["api.example.com"],
          specContent: PETSTORE_SPEC,
        },
      });
      expect(create.statusCode).toBe(403);
      expect(create.json()).toMatchObject({
        error: { code: "TENANT_ROLE_FORBIDDEN" },
      });
    } finally {
      await app.close();
    }
  });

  it("reports dependency checks on health, maps bad/oversized JSON, and fails closed without Supabase Auth", async () => {
    const app = await buildApp({
      repository: createMemoryRepository(),
      authenticator: createUnconfiguredAuthenticator(),
      maxBodyBytes: 128,
      healthCheck: async () => ({
        ok: true,
        checks: {
          database: "ok",
          redis: "ok",
          supabaseAuth: "not_configured",
        },
      }),
    });

    try {
      const health = await app.inject({
        method: "GET",
        url: "/api/v1/health",
      });
      expect(health.statusCode).toBe(200);
      expect(health.json()).toEqual({
        ok: true,
        service: "chainmcp-api",
        checks: {
          database: "ok",
          redis: "ok",
          supabaseAuth: "not_configured",
        },
      });

      const unauth = await app.inject({
        method: "GET",
        url: "/api/v1/tenants",
        headers: { authorization: "Bearer anything" },
      });
      expect(unauth.statusCode).toBe(401);
    } finally {
      await app.close();
    }

    const authedApp = await buildApp({
      repository: createMemoryRepository(),
      authenticator: createFakeAuth(),
      maxBodyBytes: 128,
    });
    try {
      const badJson = await authedApp.inject({
        method: "POST",
        url: "/api/v1/tenants",
        headers: {
          authorization: "Bearer token-a",
          "content-type": "application/json",
        },
        payload: "{bad json",
      });
      expect(badJson.statusCode).toBe(400);
      expect(badJson.json()).toMatchObject({
        error: { code: "INVALID_REQUEST" },
      });

      const tooLarge = await authedApp.inject({
        method: "POST",
        url: "/api/v1/tenants",
        headers: {
          authorization: "Bearer token-a",
          "content-type": "application/json",
        },
        payload: JSON.stringify({ slug: "acme", name: "a".repeat(256) }),
      });
      expect(tooLarge.statusCode).toBe(413);
    } finally {
      await authedApp.close();
    }
  });

  it("serves liveness without calling dependency health checks", async () => {
    const healthCheck = vi.fn(async () => ({
      ok: false,
      checks: { database: "down", redis: "down" },
    }));
    const app = await buildApp({
      repository: createMemoryRepository(),
      authenticator: createFakeAuth(),
      healthCheck,
    });

    try {
      const live = await app.inject({
        method: "GET",
        url: "/api/v1/health/live",
      });
      expect(live.statusCode).toBe(200);
      expect(live.json()).toEqual({ ok: true, service: "chainmcp-api" });
      expect(healthCheck).not.toHaveBeenCalled();

      const readiness = await app.inject({
        method: "GET",
        url: "/api/v1/health",
      });
      expect(readiness.statusCode).toBe(503);
      expect(healthCheck).toHaveBeenCalledTimes(1);

      healthCheck.mockRejectedValueOnce(new Error("dependencies unavailable"));
      const liveWhileThrowing = await app.inject({
        method: "GET",
        url: "/api/v1/health/live",
      });
      expect(liveWhileThrowing.statusCode).toBe(200);
      expect(liveWhileThrowing.json()).toEqual({
        ok: true,
        service: "chainmcp-api",
      });
      expect(healthCheck).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it("probes the dependency-free liveness endpoint in the container HEALTHCHECK", async () => {
    const dockerfile = await readFile(API_DOCKERFILE_URL, "utf8");
    const lines = dockerfile.split("\n");
    const start = lines.findIndex((line) => line.startsWith("HEALTHCHECK"));
    expect(start).toBeGreaterThanOrEqual(0);
    const healthcheckLines: string[] = [];
    for (let i = start; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      healthcheckLines.push(line);
      if (!line.trimEnd().endsWith("\\")) {
        break;
      }
    }
    const healthcheck = healthcheckLines.join("\n");
    expect(healthcheck).toContain("/api/v1/health/live");
    expect(healthcheck).not.toMatch(/\/api\/v1\/health(?![/\w-])/);
  });

  it("generates OpenAPI 3.1 docs via @fastify/swagger and rate-limits non-health routes", async () => {
    const app = await buildApp({
      repository: createMemoryRepository(),
      authenticator: createFakeAuth(),
      enableApiDocs: true,
      rateLimitMax: 2,
    });

    try {
      await app.ready();
      const spec = app.swagger() as {
        openapi?: string;
        paths?: Record<string, unknown>;
      };
      expect(spec.openapi).toBe("3.1.0");
      expect(spec.paths).toHaveProperty("/api/v1/tenants");
      expect(spec.paths).toHaveProperty(
        "/api/v1/tenants/{tenantSlug}/contracts",
      );
      expect(spec.paths).toHaveProperty("/api/v1/tenants/{tenantSlug}/bundles");
      expect(spec.paths).toHaveProperty(
        "/api/v1/tenants/{tenantSlug}/bundles/{bundleSlug}/export",
      );

      // /health stays exempt from rate limiting
      for (let i = 0; i < 4; i += 1) {
        const res = await app.inject({ method: "GET", url: "/api/v1/health" });
        expect(res.statusCode).toBe(200);
      }

      const first = await app.inject({
        method: "GET",
        url: "/api/v1/me",
        headers: { authorization: "Bearer token-a" },
      });
      expect(first.statusCode).toBe(200);
      const second = await app.inject({
        method: "GET",
        url: "/api/v1/me",
        headers: { authorization: "Bearer token-a" },
      });
      expect(second.statusCode).toBe(200);
      const third = await app.inject({
        method: "GET",
        url: "/api/v1/me",
        headers: { authorization: "Bearer token-a" },
      });
      expect(third.statusCode).toBe(429);
      expect(third.json()).toMatchObject({
        error: { code: "RATE_LIMITED" },
      });
    } finally {
      await app.close();
    }
  });

  it("buckets rate limits by forwarded client IP only when trustProxy is enabled", async () => {
    const app = await buildApp({
      repository: createMemoryRepository(),
      authenticator: createFakeAuth(),
      rateLimitMax: 1,
      trustProxy: true,
    });

    try {
      await app.ready();
      const first = await app.inject({
        method: "GET",
        url: "/api/v1/me",
        headers: {
          authorization: "Bearer token-a",
          "x-forwarded-for": "203.0.113.10",
        },
      });
      expect(first.statusCode).toBe(200);

      const sameClient = await app.inject({
        method: "GET",
        url: "/api/v1/me",
        headers: {
          authorization: "Bearer token-a",
          "x-forwarded-for": "203.0.113.10",
        },
      });
      expect(sameClient.statusCode).toBe(429);

      const otherClient = await app.inject({
        method: "GET",
        url: "/api/v1/me",
        headers: {
          authorization: "Bearer token-a",
          "x-forwarded-for": "203.0.113.11",
        },
      });
      expect(otherClient.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("infers database TLS, supports DIRECT_URL fallback, and refuses default DB password in production", () => {
    expect(inferDatabaseSsl("postgresql://u:p@127.0.0.1:5434/chainmcp")).toBe(
      false,
    );
    expect(
      inferDatabaseSsl("postgresql://u:p@postgres.chainmcp.orb.local:5432/db"),
    ).toBe(false);
    expect(
      inferDatabaseSsl("postgresql://u:p@db.example.supabase.co:5432/postgres"),
    ).toBe(true);
    expect(
      inferDatabaseSsl(
        "postgresql://u:p@db.example.supabase.co:5432/postgres",
        false,
      ),
    ).toBe(false);

    const cfg = loadApiConfig({
      DIRECT_URL: "postgresql://postgres:secret@127.0.0.1:5434/chainmcp",
      DATABASE_POOL_MAX: "4",
      DATABASE_CONNECTION_TIMEOUT_MS: "8000",
      DATABASE_IDLE_TIMEOUT_MS: "10000",
    });
    expect(cfg.databaseUrl).toBe(
      "postgresql://postgres:secret@127.0.0.1:5434/chainmcp",
    );
    expect(cfg.databasePoolMax).toBe(4);
    expect(cfg.databaseConnectionTimeoutMs).toBe(8000);
    expect(cfg.databaseIdleTimeoutMs).toBe(10000);
    expect(cfg.databaseSslRejectUnauthorized).toBe(true);
    expect(cfg.projectName).toBe("chain-mcp");
    expect(cfg.version).toBe("0.2.0");
    expect(cfg.appDbRole).toBe("chainmcp_app");

    const customRoleConfig = loadApiConfig({
      DATABASE_URL: "postgresql://appuser:secret@db.example.com/db",
      PROJECT_NAME: "custom-service",
      VERSION: "1.2.3",
      APP_DB_ROLE: "appuser",
    });
    expect(customRoleConfig.projectName).toBe("custom-service");
    expect(customRoleConfig.version).toBe("1.2.3");
    expect(customRoleConfig.appDbRole).toBe("appuser");
    expect(cfg.trustProxy).toBe(false);

    const proxiedProd = loadApiConfig({
      VERCEL: "1",
      DATABASE_URL:
        "postgresql://chainmcp_app:strong-password@db.example.com/db",
      SUPABASE_URL: "https://example.supabase.co",
    });
    expect(proxiedProd.trustProxy).toBe(true);

    const proxyOptOut = loadApiConfig({
      VERCEL: "1",
      TRUST_PROXY: "false",
      DATABASE_URL:
        "postgresql://chainmcp_app:strong-password@db.example.com/db",
      SUPABASE_URL: "https://example.supabase.co",
    });
    expect(proxyOptOut.trustProxy).toBe(false);

    const insecureTlsConfig = loadApiConfig({
      DATABASE_URL: "postgresql://chainmcp_app:secret@db.example.com/db",
      DATABASE_SSL_REJECT_UNAUTHORIZED: "false",
    });
    expect(insecureTlsConfig.databaseSslRejectUnauthorized).toBe(false);

    const stripped = stripSslQueryParams(
      "postgresql://u:p@db.example.com:5432/postgres?sslmode=require&sslcert=x&application_name=api",
    );
    const strippedUrl = new URL(stripped);
    expect(strippedUrl.searchParams.get("sslmode")).toBeNull();
    expect(strippedUrl.searchParams.get("sslcert")).toBeNull();
    expect(strippedUrl.searchParams.get("application_name")).toBe("api");

    expect(() =>
      loadApiConfig({
        NODE_ENV: "production",
        DATABASE_URL:
          "postgresql://chainmcp_app:chainmcp_app@db.example.supabase.co:5432/postgres",
      }),
    ).toThrow(/default password/i);

    expect(() =>
      loadApiConfig({
        NODE_ENV: "production",
        DIRECT_URL:
          "postgresql://postgres:secret@db.example.supabase.co:5432/postgres",
        SUPABASE_URL: "https://example.supabase.co",
      }),
    ).toThrow(/DATABASE_URL is required in production/i);

    expect(() =>
      loadApiConfig({
        NODE_ENV: "production",
        DATABASE_URL:
          "postgresql://chainmcp_app:secret@db.example.supabase.co:5432/postgres",
      }),
    ).toThrow(/SUPABASE_URL or/i);

    expect(() =>
      loadApiConfig({
        SUPABASE_JWKS_URI:
          "https://example.supabase.co/auth/v1/.well-known/jwks.json",
      }),
    ).toThrow(/SUPABASE_JWT_ISSUER is required/i);
  });
});

describe("@chainmcp/api correlation and request ids", () => {
  it("validates incoming ids and generates safe UUIDs when absent or invalid", () => {
    expect(resolveCorrelationId({ "x-correlation-id": "cid_abc-123" })).toBe(
      "cid_abc-123",
    );
    expect(
      resolveCorrelationId({
        "x-request-id": "req-from-header",
      }),
    ).toBe("req-from-header");
    expect(resolveRequestId({ "x-request-id": "req-123" })).toBe("req-123");
    expect(resolveCorrelationId({ "x-correlation-id": "bad value!" })).toMatch(
      /^[0-9a-f-]{36}$/,
    );
    expect(resolveRequestId({ "x-request-id": "x".repeat(65) })).toMatch(
      /^[0-9a-f-]{36}$/,
    );
    expect("cid_abc-123").toMatch(SAFE_CORRELATION_ID_RE);
  });

  it("propagates ids through headers, request context, errors, and CORS", async () => {
    const app = await buildApp({
      repository: createMemoryRepository(),
      authenticator: createFakeAuth(),
      allowedOrigins: ["http://localhost:3000"],
    });
    app.get("/api/v1/probe-correlation", async (request, reply) => {
      return reply.send({
        requestId: request.id,
        correlationId: request.correlationId,
        contextCorrelationId: getCorrelationId(),
        contextRequestId: getRequestId(),
      });
    });

    try {
      const generated = await app.inject({
        method: "GET",
        url: "/api/v1/health",
      });
      expect(generated.statusCode).toBe(200);
      const generatedCid = generated.headers[
        CORRELATION_ID_HEADER.toLowerCase()
      ] as string;
      const generatedReq = generated.headers[
        REQUEST_ID_HEADER.toLowerCase()
      ] as string;
      expect(generatedCid).toMatch(/^[0-9a-f-]{36}$/);
      expect(generatedReq).toBe(generatedCid);

      const both = await app.inject({
        method: "GET",
        url: "/api/v1/probe-correlation",
        headers: {
          "x-correlation-id": "cid-client-1",
          "x-request-id": "req-client-1",
        },
      });
      expect(both.json()).toEqual({
        requestId: "req-client-1",
        correlationId: "cid-client-1",
        contextCorrelationId: "cid-client-1",
        contextRequestId: "req-client-1",
      });
      expect(both.headers[CORRELATION_ID_HEADER.toLowerCase()]).toBe(
        "cid-client-1",
      );
      expect(both.headers[REQUEST_ID_HEADER.toLowerCase()]).toBe(
        "req-client-1",
      );

      const requestOnly = await app.inject({
        method: "GET",
        url: "/api/v1/probe-correlation",
        headers: { "x-request-id": "req-only-1" },
      });
      expect(requestOnly.json()).toEqual({
        requestId: "req-only-1",
        correlationId: "req-only-1",
        contextCorrelationId: "req-only-1",
        contextRequestId: "req-only-1",
      });

      const correlationOnly = await app.inject({
        method: "GET",
        url: "/api/v1/probe-correlation",
        headers: { "x-correlation-id": "cid-only-1" },
      });
      const correlationOnlyBody = correlationOnly.json<{
        requestId: string;
        correlationId: string;
      }>();
      expect(correlationOnlyBody.correlationId).toBe("cid-only-1");
      expect(correlationOnlyBody.requestId).toMatch(/^[0-9a-f-]{36}$/);
      expect(correlationOnly.headers[CORRELATION_ID_HEADER.toLowerCase()]).toBe(
        "cid-only-1",
      );

      const invalid = await app.inject({
        method: "GET",
        url: "/api/v1/probe-correlation",
        headers: {
          "x-correlation-id": "bad value with spaces!",
          "x-request-id": "bad/req",
        },
      });
      expect(invalid.headers[CORRELATION_ID_HEADER.toLowerCase()]).toMatch(
        /^[0-9a-f-]{36}$/,
      );
      expect(invalid.headers[REQUEST_ID_HEADER.toLowerCase()]).toMatch(
        /^[0-9a-f-]{36}$/,
      );

      const unauth = await app.inject({
        method: "GET",
        url: "/api/v1/me",
        headers: { "x-correlation-id": "cid-err-1" },
      });
      expect(unauth.statusCode).toBe(401);
      expect(unauth.headers[CORRELATION_ID_HEADER.toLowerCase()]).toBe(
        "cid-err-1",
      );

      const notFound = await app.inject({
        method: "GET",
        url: "/api/v1/does-not-exist",
        headers: { "x-correlation-id": "cid-404" },
      });
      expect(notFound.statusCode).toBe(404);
      expect(notFound.headers[CORRELATION_ID_HEADER.toLowerCase()]).toBe(
        "cid-404",
      );

      const preflight = await app.inject({
        method: "OPTIONS",
        url: "/api/v1/tenants",
        headers: {
          origin: "http://localhost:3000",
          "access-control-request-method": "POST",
          "access-control-request-headers":
            "authorization, content-type, x-correlation-id",
          "x-correlation-id": "cid-preflight",
        },
      });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers[CORRELATION_ID_HEADER.toLowerCase()]).toBe(
        "cid-preflight",
      );
      expect(preflight.headers["access-control-allow-headers"]).toContain(
        "X-Correlation-ID",
      );

      expect(getCorrelationId()).toBeUndefined();
      expect(getRequestId()).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it("supports organization invites, role management, leaving, and last-owner protection", async () => {
    const repository = createMemoryRepository();
    const users = new Map([
      ["user-a", { id: USER_A, email: "user-a@example.com" }],
      ["user-b", { id: USER_B, email: "user-b@example.com" }],
    ]);
    const authenticator: RequestAuthenticator = {
      async authenticate(request) {
        const raw = request.headers.authorization;
        const auth = Array.isArray(raw) ? (raw[0] ?? "") : (raw ?? "");
        const match = auth.match(/^Bearer\s+(.+)$/i);
        return match ? users.get(match[1]!) : undefined;
      },
    };
    const app = await buildApp({
      repository,
      authenticator,
      allowedOrigins: ["http://localhost:3000"],
      rateLimitMax: false,
    });

    try {
      // User A creates org
      const orgRes = await app.inject({
        method: "POST",
        url: "/api/v1/tenants",
        headers: { authorization: "Bearer user-a" },
        payload: { slug: "acme-team", name: "Acme Team" },
      });
      expect(orgRes.statusCode).toBe(201);

      // Owner cannot be removed or demoted when they are the last owner
      const initialMembersRes = await app.inject({
        method: "GET",
        url: "/api/v1/tenants/acme-team/members",
        headers: { authorization: "Bearer user-a" },
      });
      expect(initialMembersRes.statusCode).toBe(200);
      const initialMembers = initialMembersRes.json().members as Array<{
        id: number;
        role: string;
        email?: string;
      }>;
      expect(initialMembers).toHaveLength(1);
      expect(initialMembers[0]?.email).toBe("user-a@example.com");
      const ownerMemberId = initialMembers[0]!.id;

      const demoteLastOwner = await app.inject({
        method: "PATCH",
        url: `/api/v1/tenants/acme-team/members/${ownerMemberId}`,
        headers: { authorization: "Bearer user-a" },
        payload: { role: "member" },
      });
      expect(demoteLastOwner.statusCode).toBe(409);

      const removeLastOwner = await app.inject({
        method: "DELETE",
        url: `/api/v1/tenants/acme-team/members/${ownerMemberId}`,
        headers: { authorization: "Bearer user-a" },
      });
      expect(removeLastOwner.statusCode).toBe(409);

      // User A invites User B as member
      const inviteRes = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme-team/invites",
        headers: { authorization: "Bearer user-a" },
        payload: { email: "user-b@example.com", role: "member" },
      });
      expect(inviteRes.statusCode).toBe(201);
      const { token } = inviteRes.json() as { token: string };
      expect(token.length).toBeGreaterThan(20);

      // Wrong user cannot accept User B's invite
      const wrongUserAccept = await app.inject({
        method: "POST",
        url: "/api/v1/invites/accept",
        headers: { authorization: "Bearer user-a" },
        payload: { token },
      });
      expect(wrongUserAccept.statusCode).toBe(403);

      // User B accepts invite
      const acceptRes = await app.inject({
        method: "POST",
        url: "/api/v1/invites/accept",
        headers: { authorization: "Bearer user-b" },
        payload: { token },
      });
      expect(acceptRes.statusCode).toBe(200);
      expect(acceptRes.json().tenant.slug).toBe("acme-team");
      expect(acceptRes.json().member.role).toBe("member");

      // Member sees members list but NOT pending invites
      const memberView = await app.inject({
        method: "GET",
        url: "/api/v1/tenants/acme-team/members",
        headers: { authorization: "Bearer user-b" },
      });
      expect(memberView.statusCode).toBe(200);
      expect(memberView.json().members).toHaveLength(2);
      expect(memberView.json().invites).toHaveLength(0);

      // Member cannot invite or change roles
      const memberInvite = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme-team/invites",
        headers: { authorization: "Bearer user-b" },
        payload: { email: "user-c@example.com", role: "member" },
      });
      expect(memberInvite.statusCode).toBe(403);

      // Owner promotes User B to admin
      const memberBId = (
        memberView.json().members as Array<{ id: number; email?: string }>
      ).find((m) => m.email === "user-b@example.com")!.id;
      const promoteRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/tenants/acme-team/members/${memberBId}`,
        headers: { authorization: "Bearer user-a" },
        payload: { role: "admin" },
      });
      expect(promoteRes.statusCode).toBe(200);
      expect(promoteRes.json().member.role).toBe("admin");

      // Admin cannot invite another admin, but can invite a member and revoke it
      const adminInviteAdmin = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme-team/invites",
        headers: { authorization: "Bearer user-b" },
        payload: { email: "user-c@example.com", role: "admin" },
      });
      expect(adminInviteAdmin.statusCode).toBe(403);

      const adminInviteMember = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme-team/invites",
        headers: { authorization: "Bearer user-b" },
        payload: { email: "user-c@example.com", role: "member" },
      });
      expect(adminInviteMember.statusCode).toBe(201);
      const revokeId = adminInviteMember.json().invite.id as number;
      const revokeToken = adminInviteMember.json().token as string;

      const revokeRes = await app.inject({
        method: "DELETE",
        url: `/api/v1/tenants/acme-team/invites/${revokeId}`,
        headers: { authorization: "Bearer user-b" },
      });
      expect(revokeRes.statusCode).toBe(200);

      // Revoked invite cannot be accepted
      const revokedAccept = await app.inject({
        method: "POST",
        url: "/api/v1/invites/accept",
        headers: { authorization: "Bearer user-b" },
        payload: { token: revokeToken },
      });
      expect(revokedAccept.statusCode).toBe(409);

      // User B leaves the org
      const leaveRes = await app.inject({
        method: "DELETE",
        url: `/api/v1/tenants/acme-team/members/${memberBId}`,
        headers: { authorization: "Bearer user-b" },
      });
      expect(leaveRes.statusCode).toBe(200);

      // User B no longer sees the org
      const listB = await app.inject({
        method: "GET",
        url: "/api/v1/tenants",
        headers: { authorization: "Bearer user-b" },
      });
      expect(listB.statusCode).toBe(200);
      expect(listB.json().tenants).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
describe("@chainmcp/api organization invite edge cases", () => {
  it("propagates verified email from a principal into AuthenticatedUser", async () => {
    const authenticator = createAuthenticatorFromVerifier({
      async verify() {
        return {
          context: {
            requestId: "inbound-test",
            tenantId: `user:${USER_A}`,
            principal: {
              id: USER_A,
              scopes: [],
              attributes: { email: "User-A@Example.com" },
            },
          },
        };
      },
    });

    await expect(
      authenticator.authenticate({
        headers: { authorization: "Bearer verified-token" },
        url: "/api/v1/me",
        method: "GET",
      }),
    ).resolves.toEqual({
      id: USER_A,
      email: "user-a@example.com",
    });
  });

  it("extracts the verified email from a Supabase JWT into AuthenticatedUser", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-key" };
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = signTestRs256(
      {
        sub: USER_A,
        email: "User-A@Example.com",
        iss: "https://proj.supabase.co/auth/v1",
        aud: "authenticated",
        exp: nowSeconds + 300,
      },
      privateKey,
      "test-key",
    );
    const authenticator = createSupabaseAuthenticator(
      {
        supabaseUrl: "https://proj.supabase.co",
        supabaseJwtAudience: "authenticated",
      },
      {
        fetchJwks: async () => ({ keys: [jwk] }),
      },
    );

    await expect(
      authenticator.authenticate({
        headers: { authorization: `Bearer ${token}` },
        url: "/api/v1/me",
        method: "GET",
      }),
    ).resolves.toEqual({
      id: USER_A,
      email: "user-a@example.com",
    });
  });

  it("allows re-inviting an email after the previous invite expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const repository = createMemoryRepository();
    const users = new Map([
      ["user-a", { id: USER_A, email: "user-a@example.com" }],
      ["user-b", { id: USER_B, email: "user-b@example.com" }],
    ]);
    const authenticator: RequestAuthenticator = {
      async authenticate(request) {
        const raw = request.headers.authorization;
        const auth = Array.isArray(raw) ? (raw[0] ?? "") : (raw ?? "");
        const match = auth.match(/^Bearer\s+(.+)$/i);
        return match ? users.get(match[1]!) : undefined;
      },
    };
    const app = await buildApp({
      repository,
      authenticator,
      allowedOrigins: ["http://localhost:3000"],
      rateLimitMax: false,
    });

    try {
      await app.inject({
        method: "POST",
        url: "/api/v1/tenants",
        headers: { authorization: "Bearer user-a" },
        payload: { slug: "acme-expiry", name: "Acme Expiry" },
      });

      const firstInvite = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme-expiry/invites",
        headers: { authorization: "Bearer user-a" },
        payload: { email: "user-b@example.com", role: "member" },
      });
      expect(firstInvite.statusCode).toBe(201);
      const firstToken = firstInvite.json().token as string;

      vi.advanceTimersByTime(8 * 24 * 60 * 60 * 1000);

      const secondInvite = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme-expiry/invites",
        headers: { authorization: "Bearer user-a" },
        payload: { email: "user-b@example.com", role: "member" },
      });
      expect(secondInvite.statusCode).toBe(201);
      const secondToken = secondInvite.json().token as string;
      expect(secondToken).not.toBe(firstToken);

      const pending = await app.inject({
        method: "GET",
        url: "/api/v1/tenants/acme-expiry/members",
        headers: { authorization: "Bearer user-a" },
      });
      expect(pending.json().invites).toHaveLength(1);

      const expiredAccept = await app.inject({
        method: "POST",
        url: "/api/v1/invites/accept",
        headers: { authorization: "Bearer user-b" },
        payload: { token: firstToken },
      });
      expect(expiredAccept.statusCode).toBe(409);

      const freshAccept = await app.inject({
        method: "POST",
        url: "/api/v1/invites/accept",
        headers: { authorization: "Bearer user-b" },
        payload: { token: secondToken },
      });
      expect(freshAccept.statusCode).toBe(200);
    } finally {
      await app.close();
      vi.useRealTimers();
    }
  });

  it("supports updating and deleting contracts, revisions, and bundles with reference guards", async () => {
    const repository = createMemoryRepository();
    const app = await buildApp({
      repository,
      authenticator: createFakeAuth(),
    });

    try {
      await app.inject({
        method: "POST",
        url: "/api/v1/tenants",
        headers: { authorization: "Bearer token-a" },
        payload: { slug: "acme", name: "Acme" },
      });

      const v1 = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/contracts",
        headers: { authorization: "Bearer token-a" },
        payload: {
          name: "petstore",
          baseUrl: "https://api.example.com",
          allowedHosts: ["api.example.com"],
          specContent: PETSTORE_SPEC,
          sourceKind: "paste",
          strict: true,
        },
      });
      expect(v1.statusCode).toBe(201);
      const v1Hash = v1.json().revision.revisionHash as string;

      const v2Spec = PETSTORE_SPEC.replace("List pets", "List all pets");
      const v2 = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/contracts",
        headers: { authorization: "Bearer token-a" },
        payload: {
          name: "petstore",
          baseUrl: "https://api.example.com",
          allowedHosts: ["api.example.com"],
          specContent: v2Spec,
          sourceKind: "paste",
          strict: true,
        },
      });
      expect(v2.statusCode).toBe(201);
      const v2Hash = v2.json().revision.revisionHash as string;

      // Create a bundle pinned to latest (v2)
      const createdBundle = await app.inject({
        method: "POST",
        url: "/api/v1/tenants/acme/bundles",
        headers: { authorization: "Bearer token-a" },
        payload: {
          slug: "starter",
          name: "Starter",
          maxTools: 10,
          transport: "http",
          tools: [{ contract: "petstore", tool: "listPets" }],
        },
      });
      expect(createdBundle.statusCode).toBe(201);

      // Renaming or deleting a referenced contract fails closed with 409
      const renameBlocked = await app.inject({
        method: "PATCH",
        url: "/api/v1/tenants/acme/contracts/petstore",
        headers: { authorization: "Bearer token-a" },
        payload: { name: "petstore-v2" },
      });
      expect(renameBlocked.statusCode).toBe(409);

      const deleteContractBlocked = await app.inject({
        method: "DELETE",
        url: "/api/v1/tenants/acme/contracts/petstore",
        headers: { authorization: "Bearer token-a" },
      });
      expect(deleteContractBlocked.statusCode).toBe(409);

      // Updating baseUrl/allowedHosts succeeds even when referenced
      const updateDest = await app.inject({
        method: "PATCH",
        url: "/api/v1/tenants/acme/contracts/petstore",
        headers: { authorization: "Bearer token-a" },
        payload: {
          baseUrl: "https://v2.example.com",
          allowedHosts: ["v2.example.com"],
        },
      });
      expect(updateDest.statusCode).toBe(200);
      expect(updateDest.json().contract.baseUrl).toBe("https://v2.example.com");

      // Deleting pinned v2 revision is blocked; deleting unpinned v1 succeeds
      const deletePinnedRev = await app.inject({
        method: "DELETE",
        url: `/api/v1/tenants/acme/contracts/petstore/revisions/${v2Hash}`,
        headers: { authorization: "Bearer token-a" },
      });
      expect(deletePinnedRev.statusCode).toBe(409);

      const deleteOldRev = await app.inject({
        method: "DELETE",
        url: `/api/v1/tenants/acme/contracts/petstore/revisions/${v1Hash}`,
        headers: { authorization: "Bearer token-a" },
      });
      expect(deleteOldRev.statusCode).toBe(200);
      expect(deleteOldRev.json().deleted).toBe(true);

      // Update bundle metadata and tools
      const updatedBundle = await app.inject({
        method: "PATCH",
        url: "/api/v1/tenants/acme/bundles/starter",
        headers: { authorization: "Bearer token-a" },
        payload: {
          name: "Starter Updated",
          transport: "stdio",
          maxTools: 20,
          tools: [
            { contract: "petstore", tool: "listPets" },
            { contract: "petstore", tool: "createPet" },
          ],
        },
      });
      expect(updatedBundle.statusCode).toBe(200);
      expect(updatedBundle.json().bundle.name).toBe("Starter Updated");
      expect(updatedBundle.json().bundle.transport).toBe("stdio");
      expect(updatedBundle.json().revision.toolCount).toBe(2);

      // Delete bundle, then contract rename and delete succeed
      const deletedBundle = await app.inject({
        method: "DELETE",
        url: "/api/v1/tenants/acme/bundles/starter",
        headers: { authorization: "Bearer token-a" },
      });
      expect(deletedBundle.statusCode).toBe(200);
      expect(deletedBundle.json().deleted).toBe(true);

      const renameAllowed = await app.inject({
        method: "PATCH",
        url: "/api/v1/tenants/acme/contracts/petstore",
        headers: { authorization: "Bearer token-a" },
        payload: { name: "petstore-renamed" },
      });
      expect(renameAllowed.statusCode).toBe(200);
      expect(renameAllowed.json().contract.name).toBe("petstore-renamed");

      const deleteAllowed = await app.inject({
        method: "DELETE",
        url: "/api/v1/tenants/acme/contracts/petstore-renamed",
        headers: { authorization: "Bearer token-a" },
      });
      expect(deleteAllowed.statusCode).toBe(200);
      expect(deleteAllowed.json().deleted).toBe(true);
    } finally {
      await app.close();
    }
  });
});
