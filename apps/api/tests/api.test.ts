import { describe, expect, it } from "vitest";

import {
  buildApp,
  CORRELATION_ID_HEADER,
  createUnconfiguredAuthenticator,
  getCorrelationId,
  getRequestId,
  inferDatabaseSsl,
  loadApiConfig,
  RepositoryConflictError,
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
  type TenantRecord,
} from "../src/index.js";

const USER_A = "11111111-1111-4111-8111-111111111111";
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
  const memberships: Array<{ tenantId: number; userId: string }> = [];
  const contracts: ContractRecord[] = [];
  const contractRevisions: ContractRevisionRecord[] = [];
  const bundles: BundleRecord[] = [];
  const bundleRevisions: BundleRevisionRecord[] = [];

  return {
    async listTenantsForUser(userId) {
      const allowed = new Set(
        memberships.filter((m) => m.userId === userId).map((m) => m.tenantId),
      );
      return tenants.filter((t) => allowed.has(t.id));
    },
    async findTenantForUser(userId, slug) {
      const tenant = tenants.find((t) => t.slug === slug);
      if (!tenant) return undefined;
      const member = memberships.some(
        (m) => m.tenantId === tenant.id && m.userId === userId,
      );
      return member ? tenant : undefined;
    },
    async createTenant({ userId, slug, name }) {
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
      memberships.push({ tenantId: tenant.id, userId });
      return tenant;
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
});
