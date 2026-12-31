import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  PostgresApiRepository,
  RepositoryConflictError,
  RepositoryForbiddenError,
} from "../src/index.js";

/**
 * Runs only when CHAINMCP_TEST_POSTGRES_URL points at a Postgres admin URL,
 * for example:
 *
 *   CHAINMCP_TEST_POSTGRES_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres \
 *     pnpm --filter @chainmcp/api test
 *
 * Each run creates, migrates, and drops an isolated temporary database so it
 * never touches the caller's chain_mcp data.
 */
const postgresUrl = process.env.CHAINMCP_TEST_POSTGRES_URL;
const describePostgres = postgresUrl ? describe : describe.skip;

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(TEST_DIR, "../migrations");

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function withDatabase(baseUrl: string, databaseName: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${databaseName}`;
  return url.toString();
}

describePostgres("PostgresApiRepository (integration)", () => {
  let tempDatabaseUrl = "";
  const databaseName = `chainmcp_api_test_${Date.now()}_${process.pid}`;
  let admin: Client;
  let setup: Client;
  let repository: PostgresApiRepository;

  beforeAll(async () => {
    const baseUrl = postgresUrl as string;
    tempDatabaseUrl = withDatabase(baseUrl, databaseName);
    admin = new Client({ connectionString: baseUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${databaseName}"`);

    setup = new Client({ connectionString: tempDatabaseUrl });
    await setup.connect();
    await setup.query("CREATE SCHEMA IF NOT EXISTS chain_mcp");
    await setup.query(`
      CREATE TABLE IF NOT EXISTS chain_mcp.schema_migrations (
        filename text PRIMARY KEY,
        checksum text NOT NULL,
        execution_ms integer NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    const files = (await readdir(MIGRATIONS_DIR))
      .filter((file) => file.endsWith(".sql"))
      .sort();
    for (const file of files) {
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      await setup.query(sql);
    }

    repository = new PostgresApiRepository({
      databaseUrl: tempDatabaseUrl,
      databaseSsl: false,
      databaseSslRejectUnauthorized: false,
      databasePoolMax: 2,
      databaseConnectionTimeoutMs: 5_000,
      databaseIdleTimeoutMs: 10_000,
    });
  });

  afterAll(async () => {
    await repository?.close();
    await setup?.end();
    if (admin) {
      await admin
        .query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`)
        .catch(() => {});
      await admin.end();
    }
  });

  it("persists memberships, invites, expiry reuse, revocation, and last-owner protection", async () => {
    const owner = await repository.createTenant({
      userId: USER_A,
      email: "Owner@Example.com",
      slug: "acme",
      name: "Acme",
    });
    expect(owner).toMatchObject({ slug: "acme", role: "owner" });

    const initialMembers = await repository.listTenantMembers(USER_A, owner.id);
    expect(initialMembers).toHaveLength(1);
    expect(initialMembers[0]?.email).toBe("owner@example.com");
    const ownerMemberId = initialMembers[0]!.id;

    await expect(
      repository.updateTenantMemberRole({
        userId: USER_A,
        tenantId: owner.id,
        memberId: ownerMemberId,
        role: "member",
      }),
    ).rejects.toBeInstanceOf(RepositoryConflictError);
    await expect(
      repository.removeTenantMember({
        userId: USER_A,
        tenantId: owner.id,
        memberId: ownerMemberId,
      }),
    ).rejects.toBeInstanceOf(RepositoryConflictError);

    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const tokenHash = hashToken("member-invite-token");
    const invite = await repository.createTenantInvite({
      userId: USER_A,
      tenantId: owner.id,
      email: "Member@Example.com",
      role: "member",
      tokenHash,
      expiresAt: future,
    });
    expect(invite.email).toBe("member@example.com");
    expect(invite.invitedBy).toBe(USER_A);

    await expect(
      repository.createTenantInvite({
        userId: USER_A,
        tenantId: owner.id,
        email: "member@example.com",
        role: "member",
        tokenHash: hashToken("duplicate-token"),
        expiresAt: future,
      }),
    ).rejects.toBeInstanceOf(RepositoryConflictError);

    await expect(
      repository.acceptTenantInvite({
        userId: USER_B,
        email: "wrong@example.com",
        tokenHash,
      }),
    ).rejects.toBeInstanceOf(RepositoryForbiddenError);
    const accepted = await repository.acceptTenantInvite({
      userId: USER_B,
      email: "member@example.com",
      tokenHash,
    });
    expect(accepted.tenant.role).toBe("member");
    expect(accepted.member.userId).toBe(USER_B);

    const tenantsForB = await repository.listTenantsForUser(USER_B);
    expect(tenantsForB).toHaveLength(1);
    expect(tenantsForB[0]).toMatchObject({ slug: "acme", role: "member" });

    await expect(
      repository.acceptTenantInvite({
        userId: USER_B,
        email: "member@example.com",
        tokenHash,
      }),
    ).rejects.toBeInstanceOf(RepositoryConflictError);

    const memberB = (await repository.listTenantMembers(USER_A, owner.id)).find(
      (member) => member.userId === USER_B,
    )!;
    const promoted = await repository.updateTenantMemberRole({
      userId: USER_A,
      tenantId: owner.id,
      memberId: memberB.id,
      role: "admin",
    });
    expect(promoted.role).toBe("admin");
    expect(
      (await repository.listTenantMembers(USER_B, owner.id)).map(
        (member) => member.userId,
      ),
    ).toEqual(expect.arrayContaining([USER_A, USER_B]));

    const revokeHash = hashToken("revoke-token");
    const revocable = await repository.createTenantInvite({
      userId: USER_A,
      tenantId: owner.id,
      email: "revoke@example.com",
      role: "member",
      tokenHash: revokeHash,
      expiresAt: future,
    });
    expect(
      await repository.revokeTenantInvite({
        userId: USER_A,
        tenantId: owner.id,
        inviteId: revocable.id,
      }),
    ).toBe(true);
    await expect(
      repository.acceptTenantInvite({
        userId: USER_C,
        email: "revoke@example.com",
        tokenHash: revokeHash,
      }),
    ).rejects.toBeInstanceOf(RepositoryConflictError);

    const expiredHash = hashToken("expired-token");
    await repository.createTenantInvite({
      userId: USER_A,
      tenantId: owner.id,
      email: "expired@example.com",
      role: "member",
      tokenHash: expiredHash,
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
    });
    const freshHash = hashToken("fresh-token");
    await expect(
      repository.createTenantInvite({
        userId: USER_A,
        tenantId: owner.id,
        email: "expired@example.com",
        role: "member",
        tokenHash: freshHash,
        expiresAt: future,
      }),
    ).resolves.toMatchObject({ email: "expired@example.com" });
    await expect(
      repository.acceptTenantInvite({
        userId: USER_C,
        email: "expired@example.com",
        tokenHash: expiredHash,
      }),
    ).rejects.toBeInstanceOf(RepositoryConflictError);
    const pending = await repository.listPendingInvites(USER_A, owner.id);
    expect(pending.map((entry) => entry.email)).toEqual([
      "expired@example.com",
    ]);
  });

  it("serializes concurrent owner demotions so at least one owner remains", async () => {
    const owner = await repository.createTenant({
      userId: USER_A,
      email: "race-owner@example.com",
      slug: "race-org",
      name: "Race Org",
    });
    const inviteToken = "race-invite-token";
    await repository.createTenantInvite({
      userId: USER_A,
      tenantId: owner.id,
      email: "race-member@example.com",
      role: "member",
      tokenHash: hashToken(inviteToken),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    });
    await repository.acceptTenantInvite({
      userId: USER_B,
      email: "race-member@example.com",
      tokenHash: hashToken(inviteToken),
    });
    const members = await repository.listTenantMembers(USER_A, owner.id);
    const ownerA = members.find((member) => member.userId === USER_A)!;
    const ownerB = members.find((member) => member.userId === USER_B)!;
    await repository.updateTenantMemberRole({
      userId: USER_A,
      tenantId: owner.id,
      memberId: ownerB.id,
      role: "owner",
    });

    const results = await Promise.allSettled([
      repository.updateTenantMemberRole({
        userId: USER_A,
        tenantId: owner.id,
        memberId: ownerA.id,
        role: "member",
      }),
      repository.updateTenantMemberRole({
        userId: USER_B,
        tenantId: owner.id,
        memberId: ownerB.id,
        role: "member",
      }),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    expect(rejected?.reason).toBeInstanceOf(RepositoryConflictError);

    const remainingOwners = (
      await repository.listTenantMembers(USER_A, owner.id)
    ).filter((member) => member.role === "owner");
    expect(remainingOwners).toHaveLength(1);
  });

  it("enforces tenant member/invite RLS policies for owner, member, and outsider", async () => {
    const owner = await repository.createTenant({
      userId: USER_A,
      email: "rls-owner@example.com",
      slug: "rls-org",
      name: "RLS Org",
    });
    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const invite = await repository.createTenantInvite({
      userId: USER_A,
      tenantId: owner.id,
      email: "rls-member@example.com",
      role: "member",
      tokenHash: hashToken("rls-member-token"),
      expiresAt: future,
    });
    await repository.acceptTenantInvite({
      userId: USER_B,
      email: invite.email,
      tokenHash: hashToken("rls-member-token"),
    });

    const rls = new Client({ connectionString: tempDatabaseUrl });
    await rls.connect();
    try {
      await rls.query("BEGIN");
      await rls.query("SET LOCAL ROLE chainmcp_app");
      await rls.query("SELECT set_config('app.current_user_id', $1, true)", [
        USER_B,
      ]);
      const memberView = await rls.query(
        `SELECT user_id, email, role
         FROM chain_mcp.tenant_members
         WHERE tenant_id = $1
         ORDER BY id`,
        [owner.id],
      );
      expect(memberView.rows).toHaveLength(2);
      await expect(
        rls.query(
          `INSERT INTO chain_mcp.tenant_invites
             (tenant_id, email, role, token_hash, invited_by, expires_at)
           VALUES ($1, 'blocked@example.com', 'member', repeat('a', 64), $2,
                   now() + interval '7 days')`,
          [owner.id, USER_B],
        ),
      ).rejects.toThrow(/row-level security/i);
      await rls.query("ROLLBACK");

      await rls.query("BEGIN");
      await rls.query("SET LOCAL ROLE chainmcp_app");
      await rls.query("SELECT set_config('app.current_user_id', $1, true)", [
        USER_A,
      ]);
      await expect(
        rls.query(
          `INSERT INTO chain_mcp.tenant_invites
             (tenant_id, email, role, token_hash, invited_by, expires_at)
           VALUES ($1, 'allowed@example.com', 'member', repeat('b', 64), $2,
                   now() + interval '7 days')`,
          [owner.id, USER_A],
        ),
      ).resolves.toMatchObject({ rowCount: 1 });
      await rls.query("ROLLBACK");

      await rls.query("BEGIN");
      await rls.query("SET LOCAL ROLE chainmcp_app");
      await rls.query("SELECT set_config('app.current_user_id', $1, true)", [
        USER_C,
      ]);
      const outsiderView = await rls.query(
        "SELECT user_id FROM chain_mcp.tenant_members WHERE tenant_id = $1",
        [owner.id],
      );
      expect(outsiderView.rows).toHaveLength(0);
      await rls.query("ROLLBACK");
    } finally {
      await rls.end();
    }
  });

  it("enforces append-only and tenant-scoped RLS policies on audit_events", async () => {
    const owner = await repository.createTenant({
      userId: USER_A,
      email: "audit-owner@example.com",
      slug: "audit-org",
      name: "Audit Org",
    });
    const inviteToken = "audit-member-token";
    await repository.createTenantInvite({
      userId: USER_A,
      tenantId: owner.id,
      email: "audit-member@example.com",
      role: "member",
      tokenHash: hashToken(inviteToken),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    });
    await repository.acceptTenantInvite({
      userId: USER_B,
      email: "audit-member@example.com",
      tokenHash: hashToken(inviteToken),
    });

    // Repository writes both tenant-scoped and tenant-less events
    await repository.recordAuditEvent({
      userId: USER_A,
      tenantId: owner.id,
      method: "POST",
      path: "/api/v1/tenants/:tenantSlug/contracts",
      statusCode: 201,
      requestId: "req-audit-1",
      correlationId: "corr-audit-1",
    });
    await repository.recordAuditEvent({
      userId: USER_A,
      method: "POST",
      path: "/api/v1/tenants",
      statusCode: 201,
      requestId: "req-audit-2",
      correlationId: "corr-audit-2",
    });

    const rls = new Client({ connectionString: tempDatabaseUrl });
    await rls.connect();
    try {
      // Actor sees both own tenant-scoped and tenant-less events
      await rls.query("BEGIN");
      await rls.query("SET LOCAL ROLE chainmcp_app");
      await rls.query("SELECT set_config('app.current_user_id', $1, true)", [
        USER_A,
      ]);
      const actorRows = await rls.query(
        `SELECT request_id, tenant_id, user_id
         FROM chain_mcp.audit_events
         WHERE request_id IN ('req-audit-1', 'req-audit-2')
         ORDER BY request_id`,
      );
      expect(actorRows.rows.map((row) => row.request_id)).toEqual([
        "req-audit-1",
        "req-audit-2",
      ]);

      // Actor can insert for self
      await expect(
        rls.query(
          `INSERT INTO chain_mcp.audit_events
             (tenant_id, user_id, method, path, status_code, request_id)
           VALUES ($1, $2::uuid, 'PATCH', '/api/v1/tenants/:tenantSlug/bundles/:bundleSlug', 200, 'req-audit-self')`,
          [owner.id, USER_A],
        ),
      ).resolves.toMatchObject({ rowCount: 1 });

      // Actor cannot spoof another user_id
      await expect(
        rls.query(
          `INSERT INTO chain_mcp.audit_events
             (tenant_id, user_id, method, path, status_code, request_id)
           VALUES ($1, $2::uuid, 'DELETE', '/api/v1/tenants/:tenantSlug/bundles/:bundleSlug', 200, 'req-audit-spoof')`,
          [owner.id, USER_B],
        ),
      ).rejects.toThrow(/row-level security/i);
      await rls.query("ROLLBACK");

      // Append-only: UPDATE and DELETE are revoked for chainmcp_app
      await rls.query("BEGIN");
      await rls.query("SET LOCAL ROLE chainmcp_app");
      await rls.query("SELECT set_config('app.current_user_id', $1, true)", [
        USER_A,
      ]);
      await expect(
        rls.query(
          `UPDATE chain_mcp.audit_events SET status_code = 500 WHERE request_id = 'req-audit-1'`,
        ),
      ).rejects.toThrow(/permission denied/i);
      await rls.query("ROLLBACK");

      await rls.query("BEGIN");
      await rls.query("SET LOCAL ROLE chainmcp_app");
      await rls.query("SELECT set_config('app.current_user_id', $1, true)", [
        USER_A,
      ]);
      await expect(
        rls.query(
          `DELETE FROM chain_mcp.audit_events WHERE request_id = 'req-audit-1'`,
        ),
      ).rejects.toThrow(/permission denied/i);
      await rls.query("ROLLBACK");

      // Same-tenant member sees tenant-scoped event, NOT actor's tenant-less event
      await rls.query("BEGIN");
      await rls.query("SET LOCAL ROLE chainmcp_app");
      await rls.query("SELECT set_config('app.current_user_id', $1, true)", [
        USER_B,
      ]);
      const memberRows = await rls.query(
        `SELECT request_id
         FROM chain_mcp.audit_events
         WHERE request_id IN ('req-audit-1', 'req-audit-2')
         ORDER BY request_id`,
      );
      expect(memberRows.rows.map((row) => row.request_id)).toEqual([
        "req-audit-1",
      ]);
      await rls.query("ROLLBACK");

      // Outsider sees neither event
      await rls.query("BEGIN");
      await rls.query("SET LOCAL ROLE chainmcp_app");
      await rls.query("SELECT set_config('app.current_user_id', $1, true)", [
        USER_C,
      ]);
      const outsiderRows = await rls.query(
        `SELECT request_id
         FROM chain_mcp.audit_events
         WHERE request_id IN ('req-audit-1', 'req-audit-2')`,
      );
      expect(outsiderRows.rows).toHaveLength(0);
      await rls.query("ROLLBACK");
    } finally {
      await rls.end();
    }
  });
});
