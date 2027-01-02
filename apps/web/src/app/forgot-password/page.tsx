"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";

import { CookiePreferencesButton } from "@/components/cookie-consent-banner";
import { buildAuthCallbackUrl } from "@/lib/auth";
import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";

export default function ForgotPasswordPage() {
  const emailId = useId();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!isSupabaseConfigured) {
      setError("Supabase environment variables are not configured yet.");
      return;
    }
    const normalizedEmail = email.trim();
    if (!normalizedEmail) {
      setError("Please enter your account email address.");
      return;
    }

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError("Supabase environment variables are not configured yet.");
      return;
    }

    setBusy(true);
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(
        normalizedEmail,
        {
          redirectTo: buildAuthCallbackUrl(
            window.location.origin,
            "/reset-password",
          ),
        },
      );
      if (resetError) {
        setError(resetError.message);
        return;
      }
      setSentTo(normalizedEmail);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto max-w-md space-y-6 py-8 pb-24">
      <div className="space-y-2 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">
          Reset your password
        </h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Enter your account email and we&apos;ll send a secure Supabase
          recovery link.
        </p>
      </div>

      <div className="rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
        {sentTo ? (
          <div role="status" className="space-y-3 text-center">
            <h2 className="text-base font-semibold">Check your email</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              If an account exists for{" "}
              <span className="font-medium text-neutral-950 dark:text-white">
                {sentTo}
              </span>
              , a password reset link is on its way.
            </p>
            <Link
              href="/login"
              className="inline-block pt-2 text-xs font-medium underline"
            >
              Return to Sign in
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor={emailId} className="block text-sm font-medium">
                Account email
              </label>
              <input
                id={emailId}
                name="email"
                type="email"
                autoComplete="username"
                spellCheck={false}
                enterKeyHint="done"
                required
                placeholder="name@company.com"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (error) setError(null);
                }}
                className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
              />
            </div>

            {error ? (
              <p
                role="alert"
                className="rounded-lg border border-red-300 bg-red-50 p-2.5 text-xs text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
              >
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
            >
              {busy ? "Sending reset link…" : "Send reset link"}
            </button>
          </form>
        )}
      </div>

      <div className="space-y-3 text-center text-xs text-neutral-600 dark:text-neutral-400">
        <p>
          <Link href="/login" className="underline">
            Back to Sign in
          </Link>
        </p>
        <div className="flex flex-wrap items-center justify-center gap-4">
          <Link href="/privacy" className="underline">
            Privacy &amp; Cookies
          </Link>
          <CookiePreferencesButton className="underline" />
        </div>
      </div>
    </section>
  );
}
