import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "ChainMcp — Turn OpenAPI Contracts into Hardened MCP Servers",
  description:
    "Upload OpenAPI 3.x specs, curate bounded tool bundles, enforce SSRF and auth guardrails, and download standalone MCP server zip archives.",
};

const PIPELINE_STEPS = [
  { label: "01 · Upload Spec", value: "OpenAPI 3.0 / 3.1 Validation" },
  { label: "02 · Curate Bundle", value: "Pick Tools + maxTools Guardrail" },
  { label: "03 · Policy Shield", value: "SSRF · Auth · No Cached Writes" },
  { label: "04 · Export Zip", value: "HTTP or stdio Standalone Server" },
] as const;

const CAPABILITIES = [
  {
    title: "Deterministic OpenAPI compilation",
    description:
      "Validate and compile OpenAPI 3.0/3.1 specs into typed MCP tool definitions with strict diagnostics and zero compile-time I/O.",
    accent: "text-primary",
    bg: "bg-primary/10 border-primary/20",
  },
  {
    title: "Curated multi-spec bundles",
    description:
      "Select just the operations your agent needs across contracts, enforce a maxTools budget, and catch name collisions before export.",
    accent: "text-primary",
    bg: "bg-primary/10 border-primary/20",
  },
  {
    title: "SSRF & allowlist guardrails",
    description:
      "Every contract binds an exact host allowlist and base URL. Disjoint origins and malformed hosts fail closed before bundle creation.",
    accent: "text-primary",
    bg: "bg-primary/10 border-primary/20",
  },
  {
    title: "Zero embedded secrets",
    description:
      "Generated MCP servers keep inbound bearer tokens and upstream API credentials strictly as ${VAR} environment references.",
    accent: "text-primary",
    bg: "bg-primary/10 border-primary/20",
  },
  {
    title: "Isolated multi-tenant control plane",
    description:
      "Supabase Auth identifies callers while Fastify enforces tenant_members roles against a locked-down chain_mcp Postgres schema.",
    accent: "text-primary",
    bg: "bg-primary/10 border-primary/20",
  },
  {
    title: "Portable standalone runtime",
    description:
      "Export a runnable TypeScript project with manifest integrity checks, Dockerfile, .env.example, and client snippets — no lock-in.",
    accent: "text-primary",
    bg: "bg-primary/10 border-primary/20",
  },
] as const;

const WORKFLOW_STEPS = [
  {
    step: "01",
    title: "Create a tenant workspace",
    description:
      "Sign up with Supabase Auth and isolate contracts and bundles by tenant slug and role.",
  },
  {
    step: "02",
    title: "Compile your API contract",
    description:
      "Paste your OpenAPI spec with an explicit base URL and exact allowedHosts allowlist.",
  },
  {
    step: "03",
    title: "Curate a focused bundle",
    description:
      "Select read and write tools safely — caching on mutation methods is rejected automatically.",
  },
  {
    step: "04",
    title: "Download & run anywhere",
    description:
      "Export an HTTP or stdio zip archive ready for Claude Desktop, Cursor, Docker, or your own cloud.",
  },
] as const;

const EXAMPLE_SNIPPET = `# chainmcp.config.yaml (generated inside bundle zip)
server:
  transport: http
  host: 0.0.0.0
  port: 3333
destinationPolicy:
  baseUrl: https://api.example.com
  allowedHosts:
    - api.example.com
auth:
  inbound:
    tokens:
      - token: \${CHAINMCP_TOKEN}`;

export default function HomePage() {
  return (
    <div className="space-y-20 pb-12">
      {/* Hero */}
      <section className="relative overflow-hidden rounded-3xl border border-neutral-200 bg-white px-6 py-16 text-center shadow-sm sm:px-10 sm:py-20 dark:border-neutral-800 dark:bg-neutral-900">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 -top-32 h-72 bg-[radial-gradient(ellipse_at_top,rgba(225,29,72,0.16),transparent_65%)]"
        />
        <div className="relative mx-auto max-w-3xl space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-primary/25 bg-primary/10 px-3.5 py-1 text-xs font-medium text-primary">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-primary"
            />
            <span>Open-source · Pre-1.0 · Apache 2.0</span>
          </div>

          <h1 className="text-4xl font-bold tracking-tight text-neutral-950 sm:text-5xl dark:text-white">
            Turn OpenAPI contracts into{" "}
            <span className="bg-gradient-to-r from-rose-700 via-rose-600 to-red-500 bg-clip-text text-transparent dark:from-rose-400 dark:via-rose-400 dark:to-red-400">
              hardened MCP servers
            </span>
          </h1>

          <p className="mx-auto max-w-2xl text-base leading-relaxed text-neutral-600 dark:text-neutral-300">
            ChainMcp validates your API contracts, curates compact tool bundles
            with SSRF and auth guardrails, and exports standalone self-hosted
            MCP server archives ready for Claude, Cursor, or your own
            infrastructure.
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <Link
              href="/signup"
              className="rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground shadow-sm hover:bg-primary/90"
            >
              Get started free
            </Link>
            <Link
              href="/dashboard"
              className="rounded-lg border border-neutral-300 bg-white px-5 py-2.5 text-sm font-medium text-neutral-900 hover:border-primary/40 hover:bg-accent dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100 dark:hover:border-primary/40 dark:hover:bg-accent"
            >
              Open Dashboard
            </Link>
            <Link
              href="/security"
              className="rounded-lg px-4 py-2.5 text-sm font-medium text-neutral-600 underline-offset-4 hover:text-primary hover:underline dark:text-neutral-400 dark:hover:text-primary"
            >
              Security posture
            </Link>
          </div>

          <div className="mx-auto grid max-w-4xl grid-cols-1 gap-3 pt-8 text-left sm:grid-cols-2 lg:grid-cols-4">
            {PIPELINE_STEPS.map((step) => (
              <div
                key={step.label}
                className="rounded-xl border border-neutral-200 bg-neutral-50/80 px-4 py-3 dark:border-neutral-800 dark:bg-neutral-950/70"
              >
                <div className="font-mono text-[10px] uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                  {step.label}
                </div>
                <div className="mt-1 text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                  {step.value}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Capabilities */}
      <section className="space-y-8">
        <div className="max-w-2xl space-y-2">
          <p className="font-mono text-xs uppercase tracking-wider text-primary">
            Platform capabilities
          </p>
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">
            Built for safe, predictable tool surfaces
          </h2>
          <p className="text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">
            Give coding agents only the API endpoints they need — wrapped in the
            same ChainMcp runtime policies for auth, host allowlists, and
            bounded execution.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {CAPABILITIES.map((item) => (
            <article
              key={item.title}
              className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900"
            >
              <div
                className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border ${item.bg}`}
                aria-hidden="true"
              >
                <span
                  className={`h-2 w-2 rounded-full bg-current ${item.accent}`}
                />
              </div>
              <h3 className="text-sm font-semibold text-neutral-950 dark:text-white">
                {item.title}
              </h3>
              <p className="text-xs leading-relaxed text-neutral-600 dark:text-neutral-400">
                {item.description}
              </p>
            </article>
          ))}
        </div>
      </section>

      {/* Workflow + Generated Config Preview */}
      <section className="grid gap-8 lg:grid-cols-2 lg:items-center">
        <div className="space-y-6">
          <div className="space-y-2">
            <p className="font-mono text-xs uppercase tracking-wider text-primary">
              How it works
            </p>
            <h2 className="text-2xl font-bold tracking-tight">
              From contract paste to runnable server zip
            </h2>
          </div>
          <ol className="space-y-4">
            {WORKFLOW_STEPS.map((item) => (
              <li key={item.step} className="flex gap-4">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-primary/30 bg-primary/10 font-mono text-xs font-semibold text-primary">
                  {item.step}
                </span>
                <div className="space-y-0.5">
                  <h3 className="text-sm font-semibold">{item.title}</h3>
                  <p className="text-xs leading-relaxed text-neutral-600 dark:text-neutral-400">
                    {item.description}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>

        <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-neutral-950 text-neutral-100 shadow-sm dark:border-neutral-800">
          <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-2.5 text-xs text-neutral-400">
            <span className="font-mono">chainmcp.config.yaml</span>
            <span className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[10px] font-medium text-rose-300">
              Zero hardcoded secrets
            </span>
          </div>
          <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-neutral-200">
            <code>{EXAMPLE_SNIPPET}</code>
          </pre>
        </div>
      </section>

      {/* Honest Hosting Posture */}
      <section className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-6">
          <div className="text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
            Available now · Free MVP
          </div>
          <h3 className="text-lg font-semibold">
            Control-plane builder &amp; self-hosted zip export
          </h3>
          <p className="text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
            Manage tenants, compile OpenAPI contracts, curate bundles, and
            download portable HTTP or stdio MCP server archives to host on your
            own machine, Docker host, or cloud.
          </p>
        </div>
        <div className="space-y-2 rounded-2xl border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900">
          <div className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
            Planned roadmap · Not billed yet
          </div>
          <h3 className="text-lg font-semibold">
            Managed per-tenant hosting &amp; custom domains
          </h3>
          <p className="text-xs leading-relaxed text-neutral-600 dark:text-neutral-400">
            One-click cloud deployment, custom endpoints, and usage-based
            billing (P1-14) are planned on top of the exact same exported bundle
            artifacts. No credit card is required today.
          </p>
        </div>
      </section>

      {/* Final CTA */}
      <section className="space-y-4 rounded-2xl border border-neutral-200 bg-white px-6 py-10 text-center dark:border-neutral-800 dark:bg-neutral-900">
        <h2 className="text-2xl font-bold tracking-tight">
          Ready to build your first MCP bundle?
        </h2>
        <p className="mx-auto max-w-xl text-sm text-neutral-600 dark:text-neutral-400">
          Create an account in seconds, paste an OpenAPI contract, and export a
          self-contained server zip with built-in policy enforcement.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
          <Link
            href="/signup"
            className="rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            Create free account
          </Link>
          <Link
            href="/privacy"
            className="rounded-lg border border-neutral-300 px-4 py-2.5 text-sm font-medium hover:border-primary/40 hover:bg-accent dark:border-neutral-700 dark:hover:border-primary/40 dark:hover:bg-accent"
          >
            Read Privacy &amp; Cookies
          </Link>
        </div>
      </section>
    </div>
  );
}
