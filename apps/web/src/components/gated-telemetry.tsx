"use client";

import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";

import { shouldEnableTelemetry, useConsent } from "@/context/consent-context";

/**
 * Mounts Vercel Web Analytics and Speed Insights only after the user
 * explicitly selects "Accept analytics".
 */
export function GatedTelemetry() {
  const { consent, isHydrated } = useConsent();
  if (!isHydrated || !shouldEnableTelemetry(consent)) {
    return null;
  }
  return (
    <>
      <Analytics />
      <SpeedInsights />
    </>
  );
}
