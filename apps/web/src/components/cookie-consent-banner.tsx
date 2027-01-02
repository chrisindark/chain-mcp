"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";

import { useConsent } from "@/context/consent-context";

export function CookieConsentBanner() {
  const {
    consent,
    isHydrated,
    isPreferencesOpen,
    setConsent,
    closePreferences,
  } = useConsent();

  const bannerRef = useRef<HTMLDivElement>(null);
  const shouldShow = isHydrated && (consent === null || isPreferencesOpen);

  useEffect(() => {
    if (!shouldShow || !isPreferencesOpen) return;
    bannerRef.current?.focus();
  }, [shouldShow, isPreferencesOpen]);

  useEffect(() => {
    if (!shouldShow || !isPreferencesOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closePreferences();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shouldShow, isPreferencesOpen, closePreferences]);

  if (!shouldShow) return null;

  return (
    <div
      ref={bannerRef}
      id="cookie-consent-banner"
      tabIndex={-1}
      role="region"
      aria-label="Cookie and privacy preferences"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-50 p-3 focus:outline-none sm:p-4"
    >
      <div
        className={`pointer-events-auto mx-auto max-w-4xl rounded-xl border border-neutral-300 bg-white/95 p-4 shadow-lg backdrop-blur dark:border-neutral-700 dark:bg-neutral-900/95 ${
          isPreferencesOpen ? "ring-2 ring-primary/40" : ""
        }`}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1 text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
            <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              Cookies &amp; privacy preferences
            </p>
            <p>
              ChainMcp uses strictly necessary cookies for Supabase sign-in and
              local storage to remember this choice. Optional cookieless Vercel
              Web Analytics and Speed Insights load only if you accept.{" "}
              <Link
                href="/privacy"
                className="font-medium text-primary underline"
              >
                Privacy &amp; Cookies
              </Link>
              .
            </p>
            {isPreferencesOpen && consent !== null ? (
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                Current choice:{" "}
                <span className="font-medium text-neutral-900 dark:text-neutral-100">
                  {consent === "all"
                    ? "Essential + analytics"
                    : "Essential only"}
                </span>
              </p>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:pl-4">
            <button
              type="button"
              onClick={() => setConsent("essential")}
              className={`whitespace-nowrap rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-900 hover:border-primary/40 hover:bg-accent dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100 dark:hover:border-primary/40 dark:hover:bg-accent ${
                consent === "essential"
                  ? "ring-2 ring-ring ring-offset-2 ring-offset-white dark:ring-offset-neutral-900"
                  : ""
              }`}
            >
              Essential only
            </button>
            <button
              type="button"
              onClick={() => setConsent("all")}
              className={`whitespace-nowrap rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 ${
                consent === "all"
                  ? "ring-2 ring-ring ring-offset-2 ring-offset-white dark:ring-offset-neutral-900"
                  : ""
              }`}
            >
              Accept analytics
            </button>
            {isPreferencesOpen && consent !== null ? (
              <button
                type="button"
                onClick={closePreferences}
                aria-label="Close cookie preferences"
                className="rounded-md border border-transparent p-1.5 text-neutral-500 hover:bg-accent hover:text-primary dark:text-neutral-400 dark:hover:bg-accent dark:hover:text-primary"
              >
                <svg
                  viewBox="0 0 16 16"
                  className="h-4 w-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  aria-hidden="true"
                >
                  <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
                </svg>
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

export function CookiePreferencesButton({
  className = "",
  children = "Cookie Preferences",
}: {
  className?: string;
  children?: ReactNode;
}) {
  const { openPreferences, isPreferencesOpen } = useConsent();
  return (
    <button
      type="button"
      onClick={openPreferences}
      aria-controls="cookie-consent-banner"
      aria-expanded={isPreferencesOpen}
      className={className}
    >
      {children}
    </button>
  );
}
