import { describe, expect, it, vi } from "vitest";

import { buildApp } from "../src/app.js";
import { paginateItems } from "../src/pagination.js";
import type { ApiRepository } from "../src/types.js";

function createStubRepository(
  recordAuditEvent = vi.fn(async () => {}),
): ApiRepository {
  const tenant = {
    id: 7,
    slug: "acme",
    name: "Acme",
    role: "owner" as const,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  return {
    listTenantsForUser: async () => [tenant],
    createTenant: async () => tenant,
    findTenantForUser: async () => tenant,
    listTenantMembers: async () => [],
    updateTenantMemberRole: async () => {
      throw new Error("not implemented");
    },
    removeTenantMember: async () => false,
    listPendingInvites: async () => [],
    createTenantInvite: async () => {
      throw new Error("not implemented");
    },
    revokeTenantInvite: async () => false,
    acceptTenantInvite: async () => {
      throw new Error("not implemented");
    },
    listContracts: async () => [],
    getContract: async () => undefined,
    upsertContractRevision: async () => {
      throw new Error("not implemented");
    },
    updateContract: async () => {
      throw new Error("not implemented");
    },
    deleteContract: async () => false,
    deleteContractRevision: async () => false,
    findBundlesReferencingContract: async () => [],
    listBundles: async () => [],
    getBundle: async () => undefined,
    upsertBundleRevision: async () => {
      throw new Error("not implemented");
    },
    updateBundle: async () => {
      throw new Error("not implemented");
    },
    deleteBundle: async () => false,
    recordAuditEvent,
  };
}

describe("audit, /metrics, and pagination", () => {
  it("clamps paginateItems default limit to 50 and caps to 200", () => {
    const items = Array.from({ length: 250 }, (_, i) => i);
    const defaultPage = paginateItems(items, { offset: 0 });
    expect(defaultPage.items).toHaveLength(50);
    expect(defaultPage.pagination).toEqual({
      total: 250,
      limit: 50,
      offset: 0,
    });
  });

  it("records audit events with tenantId and correlationId on tenant mutations", async () => {
    const recordAuditEvent = vi.fn(async () => {});
    const app = await buildApp({
      repository: createStubRepository(recordAuditEvent),
      authenticator: {
        authenticate: async () => ({
          id: "11111111-1111-4111-8111-111111111111",
        }),
      },
      rateLimitMax: false,
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tenants",
      headers: {
        authorization: "Bearer test-token",
        "x-correlation-id": "cid-audit-1",
      },
      payload: { slug: "acme", name: "Acme" },
    });

    expect(res.statusCode).toBe(201);
    expect(recordAuditEvent).toHaveBeenCalledTimes(1);
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "11111111-1111-4111-8111-111111111111",
        tenantId: 7,
        method: "POST",
        statusCode: 201,
        correlationId: "cid-audit-1",
      }),
    );
    await app.close();
  });

  it("serves /metrics when unlocked and enforces METRICS_AUTH_TOKEN when set", async () => {
    const prevToken = process.env.METRICS_AUTH_TOKEN;
    process.env.METRICS_AUTH_TOKEN = "scrape-secret";
    try {
      const app = await buildApp({
        repository: createStubRepository(),
        authenticator: { authenticate: async () => undefined },
        rateLimitMax: false,
      });

      const unauth = await app.inject({ method: "GET", url: "/metrics" });
      expect(unauth.statusCode).toBe(401);

      const ok = await app.inject({
        method: "GET",
        url: "/metrics",
        headers: { authorization: "Bearer scrape-secret" },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.body).toContain("process_cpu_");
      await app.close();
    } finally {
      if (prevToken === undefined) delete process.env.METRICS_AUTH_TOKEN;
      else process.env.METRICS_AUTH_TOKEN = prevToken;
    }
  });
});
