-- ChainMcp control-plane schema, isolated inside `chain_mcp` so it never
-- collides with sibling services (for example echo-gate) in `public`.

CREATE SCHEMA IF NOT EXISTS chain_mcp;

-- Defense in depth: revoke direct PostgREST/API role access if Supabase roles exist.
-- All control-plane access goes through apps/api after verifying the Supabase JWT.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON SCHEMA chain_mcp FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON SCHEMA chain_mcp FROM authenticated;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS chain_mcp.tenants (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chain_mcp.tenant_members (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id bigint NOT NULL REFERENCES chain_mcp.tenants (id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id)
);

-- Index the non-leading FK / lookup column for member-to-tenant queries.
CREATE INDEX IF NOT EXISTS tenant_members_user_id_idx
  ON chain_mcp.tenant_members (user_id);

CREATE TABLE IF NOT EXISTS chain_mcp.contracts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id bigint NOT NULL REFERENCES chain_mcp.tenants (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'),
  description text,
  base_url text NOT NULL,
  allowed_hosts text[] NOT NULL CHECK (cardinality(allowed_hosts) >= 1),
  allow_insecure_http boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE IF NOT EXISTS chain_mcp.contract_revisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contract_id bigint NOT NULL REFERENCES chain_mcp.contracts (id) ON DELETE CASCADE,
  revision_hash text NOT NULL,
  spec_content text NOT NULL,
  source_kind text NOT NULL CHECK (source_kind IN ('upload', 'paste', 'url')),
  strict boolean NOT NULL DEFAULT true,
  tool_count integer NOT NULL DEFAULT 0 CHECK (tool_count >= 0),
  tools_summary jsonb NOT NULL DEFAULT '[]'::jsonb,
  diagnostics jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contract_id, revision_hash)
);

CREATE TABLE IF NOT EXISTS chain_mcp.bundles (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id bigint NOT NULL REFERENCES chain_mcp.tenants (id) ON DELETE CASCADE,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  description text,
  max_tools integer NOT NULL DEFAULT 40 CHECK (max_tools BETWEEN 1 AND 200),
  transport text NOT NULL DEFAULT 'http' CHECK (transport IN ('http', 'stdio')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug)
);

CREATE TABLE IF NOT EXISTS chain_mcp.bundle_revisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bundle_id bigint NOT NULL REFERENCES chain_mcp.bundles (id) ON DELETE CASCADE,
  revision_hash text NOT NULL,
  definition jsonb NOT NULL,
  tool_count integer NOT NULL CHECK (tool_count >= 1),
  required_scopes text[] NOT NULL DEFAULT '{}'::text[],
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bundle_id, revision_hash)
);

-- Fail-closed RLS defense in depth on every control-plane table.
-- No anon/authenticated policies are granted because apps/api mediates all access.
ALTER TABLE chain_mcp.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE chain_mcp.tenant_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE chain_mcp.contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE chain_mcp.contract_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE chain_mcp.bundles ENABLE ROW LEVEL SECURITY;
ALTER TABLE chain_mcp.bundle_revisions ENABLE ROW LEVEL SECURITY;
