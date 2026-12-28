-- Enforce tenant isolation inside PostgreSQL with RLS keyed to the verified
-- authenticated user. PostgresApiRepository sets the transaction-local
-- `app.current_user_id` GUC from the JWT subject before every query batch.
-- This replaces the permissive `USING (true)` policies from migration 0002.

CREATE OR REPLACE FUNCTION chain_mcp.current_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION chain_mcp.is_tenant_member(
  target_tenant_id bigint,
  target_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT target_user_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM chain_mcp.tenant_members m
    WHERE m.tenant_id = target_tenant_id
      AND m.user_id = target_user_id
  )
$$;

CREATE OR REPLACE FUNCTION chain_mcp.is_tenant_creator(
  target_tenant_id bigint,
  target_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT target_user_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM chain_mcp.tenants t
    WHERE t.id = target_tenant_id
      AND t.created_by = target_user_id
  )
$$;

CREATE OR REPLACE FUNCTION chain_mcp.is_contract_member(
  target_contract_id bigint,
  target_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT target_user_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM chain_mcp.contracts c
    JOIN chain_mcp.tenant_members m ON m.tenant_id = c.tenant_id
    WHERE c.id = target_contract_id
      AND m.user_id = target_user_id
  )
$$;

CREATE OR REPLACE FUNCTION chain_mcp.is_bundle_member(
  target_bundle_id bigint,
  target_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT target_user_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM chain_mcp.bundles b
    JOIN chain_mcp.tenant_members m ON m.tenant_id = b.tenant_id
    WHERE b.id = target_bundle_id
      AND m.user_id = target_user_id
  )
$$;

REVOKE ALL ON FUNCTION chain_mcp.current_user_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION chain_mcp.is_tenant_member(bigint, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION chain_mcp.is_tenant_creator(bigint, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION chain_mcp.is_contract_member(bigint, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION chain_mcp.is_bundle_member(bigint, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION chain_mcp.current_user_id() TO chainmcp_app;
GRANT EXECUTE ON FUNCTION chain_mcp.is_tenant_member(bigint, uuid) TO chainmcp_app;
GRANT EXECUTE ON FUNCTION chain_mcp.is_tenant_creator(bigint, uuid) TO chainmcp_app;
GRANT EXECUTE ON FUNCTION chain_mcp.is_contract_member(bigint, uuid) TO chainmcp_app;
GRANT EXECUTE ON FUNCTION chain_mcp.is_bundle_member(bigint, uuid) TO chainmcp_app;

DROP POLICY IF EXISTS chainmcp_app_all ON chain_mcp.tenants;
DROP POLICY IF EXISTS chainmcp_app_all ON chain_mcp.tenant_members;
DROP POLICY IF EXISTS chainmcp_app_all ON chain_mcp.contracts;
DROP POLICY IF EXISTS chainmcp_app_all ON chain_mcp.contract_revisions;
DROP POLICY IF EXISTS chainmcp_app_all ON chain_mcp.bundles;
DROP POLICY IF EXISTS chainmcp_app_all ON chain_mcp.bundle_revisions;

CREATE POLICY chainmcp_app_tenants_select ON chain_mcp.tenants
  FOR SELECT TO chainmcp_app
  USING (
    chain_mcp.is_tenant_member(id, chain_mcp.current_user_id())
    OR created_by = chain_mcp.current_user_id()
  );

CREATE POLICY chainmcp_app_tenants_insert ON chain_mcp.tenants
  FOR INSERT TO chainmcp_app
  WITH CHECK (created_by = chain_mcp.current_user_id());

CREATE POLICY chainmcp_app_tenants_update ON chain_mcp.tenants
  FOR UPDATE TO chainmcp_app
  USING (chain_mcp.is_tenant_member(id, chain_mcp.current_user_id()))
  WITH CHECK (chain_mcp.is_tenant_member(id, chain_mcp.current_user_id()));

CREATE POLICY chainmcp_app_tenant_members_select ON chain_mcp.tenant_members
  FOR SELECT TO chainmcp_app
  USING (user_id = chain_mcp.current_user_id());

CREATE POLICY chainmcp_app_tenant_members_insert ON chain_mcp.tenant_members
  FOR INSERT TO chainmcp_app
  WITH CHECK (
    user_id = chain_mcp.current_user_id()
    AND role = 'owner'
    AND chain_mcp.is_tenant_creator(tenant_id, chain_mcp.current_user_id())
  );

CREATE POLICY chainmcp_app_contracts_all ON chain_mcp.contracts
  FOR ALL TO chainmcp_app
  USING (chain_mcp.is_tenant_member(tenant_id, chain_mcp.current_user_id()))
  WITH CHECK (chain_mcp.is_tenant_member(tenant_id, chain_mcp.current_user_id()));

CREATE POLICY chainmcp_app_contract_revisions_all ON chain_mcp.contract_revisions
  FOR ALL TO chainmcp_app
  USING (chain_mcp.is_contract_member(contract_id, chain_mcp.current_user_id()))
  WITH CHECK (chain_mcp.is_contract_member(contract_id, chain_mcp.current_user_id()));

CREATE POLICY chainmcp_app_bundles_all ON chain_mcp.bundles
  FOR ALL TO chainmcp_app
  USING (chain_mcp.is_tenant_member(tenant_id, chain_mcp.current_user_id()))
  WITH CHECK (chain_mcp.is_tenant_member(tenant_id, chain_mcp.current_user_id()));

CREATE POLICY chainmcp_app_bundle_revisions_all ON chain_mcp.bundle_revisions
  FOR ALL TO chainmcp_app
  USING (chain_mcp.is_bundle_member(bundle_id, chain_mcp.current_user_id()))
  WITH CHECK (chain_mcp.is_bundle_member(bundle_id, chain_mcp.current_user_id()));
