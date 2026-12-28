import Link from "next/link";

import { CookiePreferencesButton } from "@/components/cookie-consent-banner";

export function SiteFooter() {
  return (
    <footer className="border-t border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
      <div className="mx-auto grid max-w-5xl gap-6 px-4 py-8 text-xs text-neutral-600 sm:grid-cols-4 dark:text-neutral-400">
        <div className="space-y-1.5">
          <p className="text-sm font-semibold text-neutral-950 dark:text-white">
            ChainMcp
          </p>
          <p>
            Turn OpenAPI contracts into hardened, standalone MCP server bundles.
          </p>
        </div>

        <div className="space-y-2">
          <p className="font-semibold text-neutral-900 dark:text-neutral-100">
            Product
          </p>
          <ul className="space-y-1.5">
            <li>
              <Link href="/" className="hover:underline">
                Overview
              </Link>
            </li>
            <li>
              <Link href="/dashboard" className="hover:underline">
                Dashboard
              </Link>
            </li>
            <li>
              <Link href="/settings" className="hover:underline">
                Settings
              </Link>
            </li>
          </ul>
        </div>

        <div className="space-y-2">
          <p className="font-semibold text-neutral-900 dark:text-neutral-100">
            Trust &amp; Legal
          </p>
          <ul className="space-y-1.5">
            <li>
              <Link href="/security" className="hover:underline">
                Security
              </Link>
            </li>
            <li>
              <Link href="/privacy" className="hover:underline">
                Privacy &amp; Cookies
              </Link>
            </li>
            <li>
              <Link href="/terms" className="hover:underline">
                Terms of Use
              </Link>
            </li>
            <li>
              <CookiePreferencesButton className="underline hover:text-neutral-950 dark:hover:text-white" />
            </li>
          </ul>
        </div>

        <div className="space-y-2">
          <p className="font-semibold text-neutral-900 dark:text-neutral-100">
            Account
          </p>
          <ul className="space-y-1.5">
            <li>
              <Link href="/login" className="hover:underline">
                Sign in
              </Link>
            </li>
            <li>
              <Link href="/signup" className="hover:underline">
                Create account
              </Link>
            </li>
            <li>
              <Link href="/forgot-password" className="hover:underline">
                Forgot password
              </Link>
            </li>
          </ul>
        </div>
      </div>
    </footer>
  );
}
