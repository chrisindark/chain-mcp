import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Security — ChainMcp",
  description:
    "How ChainMcp isolates tenants, verifies JWTs, guards outbound destinations, and keeps secrets out of generated MCP servers.",
};

const CONTROLS = [
  {
    title: "Authentication & JWT verification",
    description:
      "apps/web uses Supabase SSR Auth (cookie-backed sessions with PKCE callbacks). apps/api accepts no session cookies and verifies every protected request's Bearer token via JWKS/issuer defaults without trusting mutable user_metadata claims.",
  },
  {
    title: "Tenant isolation & least-privilege Postgres",
    description:
      "All control-plane tables live in the isolated chain_mcp schema. The API connects as the least-privilege chainmcp_app role (NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS) with zero access to chain_mcp.schema_migrations or public. Direct anon/authenticated access is revoked and RLS is enabled on every table.",
  },
  {
    title: "SSRF & destination allowlists",
    description:
      "Contracts require explicit HTTPS base URLs (HTTP requires allowInsecureHttp: true) and exact allowedHosts entries without wildcards, ports, paths, or embedded credentials. Bundles fail closed when contracts have disjoint host allowlists or mismatched base URLs.",
  },
  {
    title: "No cached mutations & zero embedded secrets",
    description:
      "Bundle validation rejects caching on POST, PUT, PATCH, and DELETE tools. Exported zip archives emit inbound tokens and upstream API credentials strictly as ${VAR} environment references — never hardcoded in generated configs or stored in the control-plane database.",
  },
  {
    title: "API transport hardening",
    description:
      "apps/api runs Fastify 5 with @fastify/helmet security headers, strict @fastify/cors origin allowlisting (403 ORIGIN_FORBIDDEN for disallowed origins), @fastify/rate-limit (120 req/min excluding /api/v1/health), 2 MiB JSON body limits, and redacted authorization/cookie log fields.",
  },
  {
    title: "Safe defaults & pre-1.0 posture",
    description:
      "ChainMcp is open source (Apache 2.0) and pre-1.0. Default database passwords are refused at boot when NODE_ENV=production or on Vercel, and API docs (/docs) default off in production unless explicitly enabled.",
  },
] as const;

export default function SecurityPage() {
  return (
    <article className="mx-auto max-w-3xl space-y-8 py-4 text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
      <header className="space-y-2">
        <p className="font-mono text-xs uppercase tracking-wider text-primary">
          Security Architecture
        </p>
        <h1 className="text-3xl font-semibold tracking-tight text-neutral-950 dark:text-white">
          Defense-in-depth from spec upload to exported server
        </h1>
        <p className="text-neutral-600 dark:text-neutral-400">
          Overview of the concrete security controls implemented in{" "}
          <code>apps/web</code>, <code>apps/api</code>, and generated ChainMcp
          server archives.
        </p>
      </header>

      <div className="grid gap-4 sm:grid-cols-2">
        {CONTROLS.map((control) => (
          <section
            key={control.title}
            className="space-y-2 rounded-xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900"
          >
            <h2 className="text-sm font-semibold text-neutral-950 dark:text-white">
              {control.title}
            </h2>
            <p className="text-xs leading-relaxed text-neutral-600 dark:text-neutral-400">
              {control.description}
            </p>
          </section>
        ))}
      </div>

      <section className="space-y-2 border-t border-neutral-200 pt-6 text-xs text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
        <p>
          For the complete runtime threat model and known limitations, see{" "}
          <code>SECURITY.md</code> and <code>docs/limitations.md</code> in the
          ChainMcp repository.
        </p>
        <div className="flex flex-wrap gap-4 pt-1">
          <Link href="/privacy" className="underline">
            Privacy &amp; Cookies
          </Link>
          <Link href="/terms" className="underline">
            Terms of Use
          </Link>
          <Link href="/signup" className="text-primary underline">
            Get started
          </Link>
        </div>
      </section>
    </article>
  );
}
