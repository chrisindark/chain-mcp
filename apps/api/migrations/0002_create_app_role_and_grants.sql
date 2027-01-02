-- ============================================================================
-- Migration: 0002_create_app_role_and_grants.sql
-- Purpose:
--   1. Create the least-privilege application role "chainmcp_app" (NOBYPASSRLS)
--      used by apps/api for runtime database access.
--   2. Grant DML permissions strictly inside schema "chain_mcp" (never touches
--      "public" or sibling services such as echo-gate).
--   3. Keep chain_mcp.schema_migrations restricted to the migrator role.
--   4. Add fail-closed RLS policies scoped strictly TO chainmcp_app so
--      anon/authenticated remain completely blocked.
-- ============================================================================

-- The role intentionally starts without a password. Set APP_DB_PASSWORD and
-- run `pnpm --filter @chainmcp/api db:migrate` (or db:set-role-password) so the
-- credential is never embedded in migration SQL or repository files.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chainmcp_app') THEN
    CREATE ROLE chainmcp_app WITH
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      NOBYPASSRLS;
  ELSE
    ALTER ROLE chainmcp_app WITH
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      NOBYPASSRLS;
  END IF;
END
$$;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO chainmcp_app', current_database());
END
$$;

-- Restrict schema creation strictly inside chain_mcp (never modify `public`).
REVOKE CREATE ON SCHEMA chain_mcp FROM PUBLIC;
REVOKE CREATE ON SCHEMA chain_mcp FROM chainmcp_app;
GRANT USAGE ON SCHEMA chain_mcp TO chainmcp_app;

-- Keep migration ledger inaccessible to the runtime app role.
REVOKE ALL ON TABLE chain_mcp.schema_migrations FROM PUBLIC;
REVOKE ALL ON TABLE chain_mcp.schema_migrations FROM chainmcp_app;

-- Grant DML on control-plane tables inside chain_mcp.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  chain_mcp.tenants,
  chain_mcp.tenant_members,
  chain_mcp.contracts,
  chain_mcp.contract_revisions,
  chain_mcp.bundles,
  chain_mcp.bundle_revisions
TO chainmcp_app;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA chain_mcp TO chainmcp_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA chain_mcp
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO chainmcp_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA chain_mcp
  GRANT USAGE, SELECT ON SEQUENCES TO chainmcp_app;

-- Because RLS is enabled on all chain_mcp tables (0001) and chainmcp_app is
-- NOBYPASSRLS, grant access strictly to chainmcp_app; anon/authenticated stay
-- denied with zero policies. Tenant isolation is enforced by apps/api via
-- chain_mcp.tenant_members on every tenant-scoped query.
DROP POLICY IF EXISTS chainmcp_app_all ON chain_mcp.tenants;
CREATE POLICY chainmcp_app_all ON chain_mcp.tenants
  FOR ALL TO chainmcp_app USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS chainmcp_app_all ON chain_mcp.tenant_members;
CREATE POLICY chainmcp_app_all ON chain_mcp.tenant_members
  FOR ALL TO chainmcp_app USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS chainmcp_app_all ON chain_mcp.contracts;
CREATE POLICY chainmcp_app_all ON chain_mcp.contracts
  FOR ALL TO chainmcp_app USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS chainmcp_app_all ON chain_mcp.contract_revisions;
CREATE POLICY chainmcp_app_all ON chain_mcp.contract_revisions
  FOR ALL TO chainmcp_app USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS chainmcp_app_all ON chain_mcp.bundles;
CREATE POLICY chainmcp_app_all ON chain_mcp.bundles
  FOR ALL TO chainmcp_app USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS chainmcp_app_all ON chain_mcp.bundle_revisions;
CREATE POLICY chainmcp_app_all ON chain_mcp.bundle_revisions
  FOR ALL TO chainmcp_app USING (true) WITH CHECK (true);
