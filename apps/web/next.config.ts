import type { NextConfig } from "next";

import { publicEnv } from "./src/lib/env";

const apiOrigin = (publicEnv.NEXT_PUBLIC_API_URL || "http://127.0.0.1:4000")
  .trim()
  .replace(/\/+$/, "");
const proxyApi = publicEnv.NEXT_PUBLIC_API_PROXY !== "false";

function originOf(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    return new URL(raw).origin;
  } catch {
    return undefined;
  }
}

const connectSources = new Set([
  "'self'",
  "https://vitals.vercel-insights.com",
]);
const apiConnectOrigin = originOf(apiOrigin);
if (apiConnectOrigin) connectSources.add(apiConnectOrigin);
const supabaseOrigin = originOf(publicEnv.NEXT_PUBLIC_SUPABASE_URL);
if (supabaseOrigin) {
  connectSources.add(supabaseOrigin);
  connectSources.add(
    supabaseOrigin.replace(/^https:/, "wss:").replace(/^http:/, "ws:"),
  );
}
const sentryOrigin = originOf(publicEnv.NEXT_PUBLIC_SENTRY_DSN);
if (sentryOrigin) connectSources.add(sentryOrigin);
if (process.env.NODE_ENV !== "production") {
  connectSources.add("http://localhost:*");
  connectSources.add("http://127.0.0.1:*");
  connectSources.add("ws://localhost:*");
  connectSources.add("ws://127.0.0.1:*");
}

const scriptSrc =
  process.env.NODE_ENV === "production"
    ? "script-src 'self' 'unsafe-inline' https://va.vercel-scripts.com"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://va.vercel-scripts.com";

const csp = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "img-src 'self' data: https:",
  "font-src 'self' data: https:",
  "style-src 'self' 'unsafe-inline'",
  scriptSrc,
  `connect-src ${[...connectSources].join(" ")}`,
].join("; ");

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains",
          },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          { key: "X-DNS-Prefetch-Control", value: "off" },
        ],
      },
    ];
  },
  async rewrites() {
    return proxyApi
      ? [{ source: "/api/:path*", destination: `${apiOrigin}/api/:path*` }]
      : [];
  },
};

export default nextConfig;
