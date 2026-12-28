import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Terms of Use — ChainMcp",
  description:
    "Pre-1.0 terms of use for the ChainMcp open-source control-plane MVP.",
};

export default function TermsPage() {
  return (
    <article className="mx-auto max-w-3xl space-y-6 py-4 text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
      <header className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight text-neutral-950 dark:text-white">
          Terms of Use
        </h1>
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          Pre-1.0 MVP · Apache License 2.0 core
        </p>
      </header>

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-neutral-950 dark:text-white">
          1. MVP Status &amp; Pricing
        </h2>
        <p>
          ChainMcp is currently offered as a pre-1.0 MVP with no paid billing or
          subscriptions. Managed per-tenant hosting and billing are planned for
          a future release. Features, schemas, and API contracts may evolve
          prior to 1.0.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-neutral-950 dark:text-white">
          2. Your Content &amp; Upstream APIs
        </h2>
        <p>
          You are responsible for ensuring you have authorization to upload,
          compile, and expose every OpenAPI contract and upstream API endpoint
          you configure in ChainMcp. Do not paste live API keys, bearer tokens,
          or private secrets inside OpenAPI specs or contract descriptions —
          exported servers expect secrets solely via host environment variables.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-neutral-950 dark:text-white">
          3. Acceptable Use
        </h2>
        <p>
          You may not use the control plane to probe unauthorized hosts, bypass
          destination allowlists, abuse rate limits, or disrupt other tenants.
          Accounts that violate these rules may be suspended by the deployment
          operator.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-neutral-950 dark:text-white">
          4. Warranty Disclaimer
        </h2>
        <p>
          As pre-1.0 open-source software licensed under Apache 2.0, ChainMcp is
          provided on an &ldquo;as is&rdquo; basis without uptime SLAs or
          warranties of fitness for a particular purpose. Review your exported
          configurations and host security controls before exposing any MCP
          server to untrusted traffic.
        </p>
      </section>

      <div className="flex flex-wrap gap-4 border-t border-neutral-200 pt-5 text-xs dark:border-neutral-800">
        <Link href="/privacy" className="underline">
          Privacy &amp; Cookies
        </Link>
        <Link href="/security" className="underline">
          Security
        </Link>
        <Link href="/" className="underline">
          Back to Overview
        </Link>
      </div>
    </article>
  );
}
