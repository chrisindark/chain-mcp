-- 0005_audit_events.sql
-- User-action audit trail for mutating API operations, protected by RLS.

CREATE TABLE IF NOT EXISTS chain_mcp.audit_events (
  id BIGSERIAL PRIMARY KEY,
  tenant_id BIGINT REFERENCES chain_mcp.tenants(id) ON DELETE SET NULL,
  user_id UUID NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  request_id TEXT,
  correlation_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_events_tenant_created_at
  ON chain_mcp.audit_events (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_events_user_created_at
  ON chain_mcp.audit_events (user_id, created_at DESC);

ALTER TABLE chain_mcp.audit_events ENABLE ROW LEVEL SECURITY;

REVOKE UPDATE, DELETE, TRUNCATE ON TABLE chain_mcp.audit_events FROM chainmcp_app;
GRANT SELECT, INSERT ON TABLE chain_mcp.audit_events TO chainmcp_app;
GRANT USAGE, SELECT ON SEQUENCE chain_mcp.audit_events_id_seq TO chainmcp_app;

DROP POLICY IF EXISTS chainmcp_app_audit_events_insert ON chain_mcp.audit_events;
CREATE POLICY chainmcp_app_audit_events_insert ON chain_mcp.audit_events
  FOR INSERT TO chainmcp_app
  WITH CHECK (user_id = chain_mcp.current_user_id());

DROP POLICY IF EXISTS chainmcp_app_audit_events_select ON chain_mcp.audit_events;
CREATE POLICY chainmcp_app_audit_events_select ON chain_mcp.audit_events
  FOR SELECT TO chainmcp_app
  USING (
    user_id = chain_mcp.current_user_id()
    OR (
      tenant_id IS NOT NULL
      AND chain_mcp.is_tenant_member(tenant_id, chain_mcp.current_user_id())
    )
  );
