-- ============================================================================
-- Migration: 0004_tenant_members_and_invites.sql
-- Purpose:
--   1. Store optional member email snapshot on chain_mcp.tenant_members so
--      apps/api can display org members without accessing auth.users.
--   2. Create chain_mcp.tenant_invites for email-scoped, SHA-256-hashed invite
--      tokens (copyable invite links now; Brevo email delivery later).
--   3. Extend the RLS policies from 0003_tenant_isolation_rls.sql so members
--      can list teammates, owners/admins manage invites & memberships, and
--      invite acceptance runs atomically via a SECURITY DEFINER helper.
-- ============================================================================

ALTER TABLE chain_mcp.tenant_members
  ADD COLUMN IF NOT EXISTS email text;

CREATE TABLE IF NOT EXISTS chain_mcp.tenant_invites (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id bigint NOT NULL REFERENCES chain_mcp.tenants (id) ON DELETE CASCADE,
  email text NOT NULL CHECK (char_length(btrim(email)) BETWEEN 3 AND 320),
  role text NOT NULL CHECK (role IN ('admin', 'member')),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  invited_by uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_by uuid,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- At most one active (pending) invite per email per organization.
CREATE UNIQUE INDEX IF NOT EXISTS tenant_invites_active_email_idx
  ON chain_mcp.tenant_invites (tenant_id, lower(email))
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS tenant_invites_tenant_id_idx
  ON chain_mcp.tenant_invites (tenant_id);

CREATE OR REPLACE FUNCTION chain_mcp.is_tenant_admin(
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
      AND m.role IN ('owner', 'admin')
  )
$$;

CREATE OR REPLACE FUNCTION chain_mcp.is_tenant_owner(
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
      AND m.role = 'owner'
  )
$$;

REVOKE ALL ON FUNCTION chain_mcp.is_tenant_admin(bigint, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION chain_mcp.is_tenant_owner(bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION chain_mcp.is_tenant_admin(bigint, uuid) TO chainmcp_app;
GRANT EXECUTE ON FUNCTION chain_mcp.is_tenant_owner(bigint, uuid) TO chainmcp_app;

-- Update tenant_members RLS policies so org members can see teammates,
-- owners can change roles, and owners/admins/self can remove memberships.
DROP POLICY IF EXISTS chainmcp_app_tenant_members_select ON chain_mcp.tenant_members;
CREATE POLICY chainmcp_app_tenant_members_select ON chain_mcp.tenant_members
  FOR SELECT TO chainmcp_app
  USING (
    user_id = chain_mcp.current_user_id()
    OR chain_mcp.is_tenant_member(tenant_id, chain_mcp.current_user_id())
  );

DROP POLICY IF EXISTS chainmcp_app_tenant_members_update ON chain_mcp.tenant_members;
CREATE POLICY chainmcp_app_tenant_members_update ON chain_mcp.tenant_members
  FOR UPDATE TO chainmcp_app
  USING (chain_mcp.is_tenant_owner(tenant_id, chain_mcp.current_user_id()))
  WITH CHECK (chain_mcp.is_tenant_owner(tenant_id, chain_mcp.current_user_id()));

DROP POLICY IF EXISTS chainmcp_app_tenant_members_delete ON chain_mcp.tenant_members;
CREATE POLICY chainmcp_app_tenant_members_delete ON chain_mcp.tenant_members
  FOR DELETE TO chainmcp_app
  USING (
    user_id = chain_mcp.current_user_id()
    OR chain_mcp.is_tenant_owner(tenant_id, chain_mcp.current_user_id())
    OR (
      chain_mcp.is_tenant_admin(tenant_id, chain_mcp.current_user_id())
      AND role = 'member'
    )
  );

-- Lock chain_mcp.tenant_invites strictly to owners/admins of the org.
ALTER TABLE chain_mcp.tenant_invites ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  chain_mcp.tenant_invites
TO chainmcp_app;

GRANT USAGE, SELECT ON SEQUENCE
  chain_mcp.tenant_invites_id_seq
TO chainmcp_app;

DROP POLICY IF EXISTS chainmcp_app_all ON chain_mcp.tenant_invites;
DROP POLICY IF EXISTS chainmcp_app_tenant_invites_admin ON chain_mcp.tenant_invites;
CREATE POLICY chainmcp_app_tenant_invites_admin ON chain_mcp.tenant_invites
  FOR ALL TO chainmcp_app
  USING (chain_mcp.is_tenant_admin(tenant_id, chain_mcp.current_user_id()))
  WITH CHECK (chain_mcp.is_tenant_admin(tenant_id, chain_mcp.current_user_id()));

-- Atomic invite lookup + acceptance for a caller who is not yet a member.
-- Uses SECURITY DEFINER with locked search_path; verifies token hash, expiry,
-- revocation, and matching caller email before inserting into tenant_members.
CREATE OR REPLACE FUNCTION chain_mcp.accept_tenant_invite(
  target_token_hash text,
  target_user_id uuid,
  target_email text
)
RETURNS TABLE (
  outcome text,
  tenant_id bigint,
  tenant_slug text,
  tenant_name text,
  tenant_created_at timestamptz,
  tenant_updated_at timestamptz,
  member_id bigint,
  member_user_id uuid,
  member_email text,
  member_role text,
  member_created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_invite record;
  v_member record;
  v_email text := lower(btrim(target_email));
BEGIN
  IF target_user_id IS NULL OR v_email IS NULL OR v_email = '' THEN
    outcome := 'forbidden';
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT i.id, i.tenant_id, i.email, i.role, i.expires_at,
         i.accepted_at, i.revoked_at,
         t.slug, t.name, t.created_at AS t_created_at, t.updated_at AS t_updated_at
  INTO v_invite
  FROM chain_mcp.tenant_invites i
  JOIN chain_mcp.tenants t ON t.id = i.tenant_id
  WHERE i.token_hash = target_token_hash
  FOR UPDATE OF i;

  IF NOT FOUND THEN
    outcome := 'not_found';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_invite.revoked_at IS NOT NULL THEN
    outcome := 'revoked';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_invite.accepted_at IS NOT NULL THEN
    outcome := 'already_accepted';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_invite.expires_at <= now() THEN
    outcome := 'expired';
    RETURN NEXT;
    RETURN;
  END IF;

  IF lower(btrim(v_invite.email)) <> v_email THEN
    outcome := 'email_mismatch';
    RETURN NEXT;
    RETURN;
  END IF;

  INSERT INTO chain_mcp.tenant_members (tenant_id, user_id, role, email)
  VALUES (v_invite.tenant_id, target_user_id, v_invite.role, v_email)
  ON CONFLICT ON CONSTRAINT tenant_members_tenant_id_user_id_key DO UPDATE SET
    email = COALESCE(EXCLUDED.email, chain_mcp.tenant_members.email)
  RETURNING id, user_id, email, role, created_at
  INTO v_member;

  UPDATE chain_mcp.tenant_invites
  SET accepted_at = now(), accepted_by = target_user_id
  WHERE id = v_invite.id;

  outcome := 'ok';
  tenant_id := v_invite.tenant_id;
  tenant_slug := v_invite.slug;
  tenant_name := v_invite.name;
  tenant_created_at := v_invite.t_created_at;
  tenant_updated_at := v_invite.t_updated_at;
  member_id := v_member.id;
  member_user_id := v_member.user_id;
  member_email := v_member.email;
  member_role := v_member.role;
  member_created_at := v_member.created_at;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION chain_mcp.accept_tenant_invite(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION chain_mcp.accept_tenant_invite(text, uuid, text) TO chainmcp_app;
