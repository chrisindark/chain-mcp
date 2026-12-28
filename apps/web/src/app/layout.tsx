import type { Metadata } from "next";
import type { ReactNode } from "react";

import { CookieConsentBanner } from "@/components/cookie-consent-banner";
import { GatedTelemetry } from "@/components/gated-telemetry";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { ThemeProvider } from "@/components/theme-provider";
import { ConsentProvider } from "@/context/consent-context";
import "./globals.css";

export const metadata: Metadata = {
  title: "ChainMcp — Bundle & Server Builder",
  description:
    "Manage tenants, upload OpenAPI contracts, curate MCP tool bundles, and download self-hosted MCP server zips.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var k='chain_mcp_theme';var s=localStorage.getItem(k);var d=s==='dark'||(s!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d);}catch(e){}})();",
          }}
        />
      </head>
      <body className="flex min-h-dvh flex-col bg-neutral-50 text-neutral-900 antialiased dark:bg-neutral-950 dark:text-neutral-100">
        <ThemeProvider>
          <ConsentProvider>
            <SiteHeader />
            <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">
              {children}
            </main>
            <SiteFooter />
            <CookieConsentBanner />
            <GatedTelemetry />
          </ConsentProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
