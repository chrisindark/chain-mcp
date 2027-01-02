import type { Metadata } from "next";
import Link from "next/link";

import { CookiePreferencesButton } from "@/components/cookie-consent-banner";

export const metadata: Metadata = {
  title: "Privacy & Cookies — ChainMcp",
  description:
    "How the ChainMcp web app and API handle cookies, browser storage, Postgres and Redis data, optional analytics, and third-party processors.",
};

export default function PrivacyPage() {
  return (
    <article className="mx-auto max-w-3xl space-y-8 py-4 text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
      <header className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight text-neutral-950 dark:text-white">
          Privacy &amp; Cookies
        </h1>
        <p className="text-neutral-600 dark:text-neutral-400">
          This page documents the exact cookies, browser storage, backend data
          flows, retention posture, and third-party processors used by the
          ChainMcp control-plane apps (<code>apps/web</code> and{" "}
          <code>apps/api</code>).
        </p>
        <div className="pt-2">
          <CookiePreferencesButton className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-900 hover:border-primary/40 hover:bg-accent dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:border-primary/40 dark:hover:bg-accent" />
        </div>
      </header>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-neutral-950 dark:text-white">
          1. Cookies and Browser Storage
        </h2>
        <p>
          <code>apps/api</code> uses <strong>no HTTP cookies</strong>; every
          protected endpoint expects a Supabase Auth{" "}
          <code>Authorization: Bearer</code> token. <code>apps/web</code> uses
          only the following strictly necessary items and preference key:
        </p>
        <div className="overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-neutral-100 text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">
                  Name / Key
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Storage
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Category
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Purpose
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
              <tr>
                <td className="px-3 py-2 font-mono">
                  sb-chain-mcp-auth-token*
                </td>
                <td className="px-3 py-2">HTTP cookie</td>
                <td className="px-3 py-2">Strictly necessary</td>
                <td className="px-3 py-2">
                  App-specific, host-only Supabase SSR session and chunked token
                  cookies managed by <code>@supabase/ssr</code> for sign-in,
                  session refresh in <code>proxy.ts</code>, and protecting{" "}
                  <code>/dashboard</code> and <code>/settings</code> (isolated
                  from other apps sharing the same Supabase project).
                </td>
              </tr>
              <tr>
                <td className="px-3 py-2 font-mono">
                  sb-chain-mcp-auth-token-code-verifier
                </td>
                <td className="px-3 py-2">HTTP cookie</td>
                <td className="px-3 py-2">Strictly necessary</td>
                <td className="px-3 py-2">
                  Temporary PKCE verifier used during email confirmation or auth
                  callback exchange on <code>/auth/callback</code>.
                </td>
              </tr>
              <tr>
                <td className="px-3 py-2 font-mono">
                  chain_mcp_cookie_consent
                </td>
                <td className="px-3 py-2">localStorage</td>
                <td className="px-3 py-2">Preference</td>
                <td className="px-3 py-2">
                  Stores <code>essential</code> or <code>all</code> so your
                  optional analytics choice persists across reloads. Contains no
                  personal data or tokens. Falls back to in-memory state if
                  browser storage is blocked.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="text-xs text-neutral-600 dark:text-neutral-400">
          ChainMcp does not store upstream API credentials or Supabase{" "}
          <code>service_role</code> keys in <code>localStorage</code> or
          cookies, and does not use advertising or cross-site tracking cookies.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-neutral-950 dark:text-white">
          2. Optional Analytics (Opt-In Only)
        </h2>
        <p>
          <strong>Vercel Web Analytics</strong> and{" "}
          <strong>Vercel Speed Insights</strong> are both{" "}
          <strong>disabled by default</strong>. Neither script mounts until you
          explicitly click <strong>Accept analytics</strong> in the bottom
          banner. Both are cookieless performance and aggregate page-view tools.
        </p>
        <p>
          If you choose <strong>Essential only</strong>, neither component
          renders and no analytics requests are sent. You can switch your choice
          at any time using <strong>Cookie Preferences</strong> below or in the
          footer.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-neutral-950 dark:text-white">
          3. Backend Data Flow
        </h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <strong>
              PostgreSQL (<code>chain_mcp</code> schema):
            </strong>{" "}
            Stores organization workspaces (<code>tenants</code>,{" "}
            <code>tenant_members</code>, <code>tenant_invites</code> with
            SHA-256-hashed invite tokens only), uploaded or pasted OpenAPI
            contracts and compiled tool summaries (<code>contracts</code>,{" "}
            <code>contract_revisions</code>), and bundle definitions/revisions (
            <code>bundles</code>, <code>bundle_revisions</code>). All runtime
            queries run as the least-privilege <code>chainmcp_app</code> role (
            <code>NOBYPASSRLS</code>), isolated from <code>public</code>. Direct{" "}
            <code>anon</code> and <code>authenticated</code> access to{" "}
            <code>chain_mcp</code> is revoked, and <code>apps/api</code>{" "}
            enforces tenant membership on every request after verifying the
            Supabase JWT.
          </li>
          <li>
            <strong>Generated MCP server zip exports:</strong> Compiled on
            demand in memory. Inbound tokens and upstream API credentials are
            emitted strictly as <code>${"{VAR}"}</code> environment-variable
            references, never hardcoded inside zip archives or stored in the
            database.
          </li>
          <li>
            <strong>Redis (zero-retention / ephemeral):</strong> Used only for
            ephemeral readiness pings on <code>/api/v1/health</code> in local
            and self-hosted stacks. User accounts, OpenAPI specs, and bundle
            definitions are <strong>not</strong> persisted or retained in Redis.
          </li>
          <li>
            <strong>Logs &amp; rate limiting:</strong> API logs redact{" "}
            <code>authorization</code> and <code>cookie</code> headers. Rate
            limiting (<code>120 req/min</code> per instance, excluding{" "}
            <code>/api/v1/health</code>) uses transient in-memory counters.
          </li>
          <li>
            <strong>Retention &amp; deletion:</strong> Workspace records,
            contract revisions, and bundle revisions remain in PostgreSQL until
            deleted by the workspace operator/administrator. Automated
            self-service account and tenant deletion endpoints are not yet
            exposed in <code>apps/web</code>; contact your deployment operator
            for erasure requests.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-neutral-950 dark:text-white">
          4. Third-Party Processors
        </h2>
        <div className="overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-neutral-100 text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">
                  Processor
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Role in ChainMcp
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Data processed
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
              <tr>
                <td className="px-3 py-2 font-medium">Supabase</td>
                <td className="px-3 py-2">
                  Authentication &amp; hosted PostgreSQL
                </td>
                <td className="px-3 py-2">
                  Account email, hashed auth credentials, session tokens/JWKS,
                  and control-plane tables stored in the <code>chain_mcp</code>{" "}
                  schema.
                </td>
              </tr>
              <tr>
                <td className="px-3 py-2 font-medium">Vercel</td>
                <td className="px-3 py-2">
                  Hosting, serverless functions &amp; optional analytics
                </td>
                <td className="px-3 py-2">
                  HTTP request routing for <code>apps/web</code> and{" "}
                  <code>apps/api</code>; opt-in cookieless page views and Web
                  Vitals only after clicking <strong>Accept analytics</strong>.
                </td>
              </tr>
              <tr>
                <td className="px-3 py-2 font-medium">LLM providers</td>
                <td className="px-3 py-2">None in the control plane</td>
                <td className="px-3 py-2">
                  <code>apps/web</code> and <code>apps/api</code> do{" "}
                  <strong>not</strong> transmit specs, contracts, or user data
                  to any LLM provider. When you run an exported MCP server in
                  your own AI client, tool schemas and call payloads pass
                  directly between that client and the provider you configure.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3 border-t border-neutral-200 pt-6 dark:border-neutral-800">
        <h2 className="text-lg font-semibold text-neutral-950 dark:text-white">
          5. Managing Your Choice
        </h2>
        <p>
          You can change or withdraw optional analytics consent at any time.
          Clearing site data in your browser also removes{" "}
          <code>chain_mcp_cookie_consent</code> and your Supabase auth cookies.
        </p>
        <div className="flex flex-wrap items-center gap-4 pt-1">
          <CookiePreferencesButton className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90" />
          <Link href="/dashboard" className="text-primary text-xs underline">
            Back to Dashboard
          </Link>
          <Link href="/login" className="text-primary text-xs underline">
            Sign in
          </Link>
        </div>
      </section>
    </article>
  );
}
