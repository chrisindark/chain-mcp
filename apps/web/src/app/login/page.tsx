"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useId, useState, type FormEvent } from "react";

import { CookiePreferencesButton } from "@/components/cookie-consent-banner";
import {
  buildAuthCallbackUrl,
  isEmailNotConfirmedMessage,
  safeRedirectPath,
} from "@/lib/auth";
import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const emailId = useId();
  const passwordId = useId();
  const nextPath = safeRedirectPath(searchParams.get("next"), "/dashboard");
  const callbackError = searchParams.get("error") === "auth";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(
    callbackError
      ? "The sign-in or recovery link could not be verified. Please try again."
      : null,
  );
  const [busy, setBusy] = useState(false);
  const [unconfirmedEmail, setUnconfirmedEmail] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const [resendNotice, setResendNotice] = useState<string | null>(null);
  const [resendError, setResendError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setUnconfirmedEmail(null);
    setResendNotice(null);
    setResendError(null);
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError(
        "Supabase Auth is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.",
      );
      return;
    }

    setBusy(true);
    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInError) {
        setUnconfirmedEmail(
          isEmailNotConfirmedMessage(signInError.message) ? email.trim() : null,
        );
        setError(signInError.message);
        return;
      }
      router.push(nextPath);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleResendConfirmation() {
    if (!unconfirmedEmail) return;
    setResendError(null);
    setResendNotice(null);
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setResendError(
        "Supabase Auth is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.",
      );
      return;
    }
    setResending(true);
    try {
      const { error: resendAuthError } = await supabase.auth.resend({
        type: "signup",
        email: unconfirmedEmail,
        options: {
          emailRedirectTo: buildAuthCallbackUrl(
            window.location.origin,
            nextPath,
          ),
        },
      });
      if (resendAuthError) {
        setResendError(resendAuthError.message);
        return;
      }
      setResendNotice(
        "Confirmation email sent again. Check your inbox and spam folder.",
      );
    } finally {
      setResending(false);
    }
  }

  return (
    <section className="mx-auto max-w-md space-y-6 py-8 pb-24">
      <div className="space-y-2 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Access your ChainMcp workspaces, contracts, and exported bundles.
        </p>
      </div>

      {!isSupabaseConfigured ? (
        <p
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
        >
          Missing Supabase configuration. Copy{" "}
          <code>apps/web/.env.example</code> to <code>apps/web/.env.local</code>
          .
        </p>
      ) : null}

      <div className="rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor={emailId} className="block text-sm font-medium">
              Email address
            </label>
            <input
              id={emailId}
              name="email"
              type="email"
              autoComplete="username"
              spellCheck={false}
              enterKeyHint="next"
              required
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                if (error) setError(null);
                setUnconfirmedEmail(null);
                setResendNotice(null);
                setResendError(null);
              }}
              className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={passwordId} className="block text-sm font-medium">
                Password
              </label>
              <div className="flex items-center gap-3 text-xs">
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-pressed={showPassword}
                  className="underline text-neutral-600 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-white"
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
                <Link
                  href="/forgot-password"
                  className="underline text-neutral-600 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-white"
                >
                  Forgot password?
                </Link>
              </div>
            </div>
            <input
              id={passwordId}
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              enterKeyHint="done"
              required
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                if (error) setError(null);
                setUnconfirmedEmail(null);
                setResendNotice(null);
                setResendError(null);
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

          {unconfirmedEmail ? (
            <div className="space-y-2 rounded-lg border border-primary/25 bg-primary/5 p-3 text-xs">
              <p className="text-neutral-700 dark:text-neutral-300">
                Need a fresh confirmation link for{" "}
                <span className="font-medium text-neutral-950 dark:text-white">
                  {unconfirmedEmail}
                </span>
                ?
              </p>
              <button
                type="button"
                onClick={() => void handleResendConfirmation()}
                disabled={resending}
                className="rounded-md border border-primary/40 bg-primary/10 px-3 py-1.5 font-medium text-primary hover:bg-primary/15 disabled:opacity-60"
              >
                {resending
                  ? "Sending confirmation email…"
                  : "Resend confirmation email"}
              </button>
              {resendNotice ? (
                <p
                  role="status"
                  className="text-emerald-700 dark:text-emerald-400"
                >
                  {resendNotice}
                </p>
              ) : null}
              {resendError ? (
                <p role="alert" className="text-red-700 dark:text-red-400">
                  {resendError}
                </p>
              ) : null}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
          >
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>

      <div className="space-y-3 text-center text-sm text-neutral-600 dark:text-neutral-400">
        <p>
          New to ChainMcp?{" "}
          <Link href="/signup" className="font-medium text-primary underline">
            Create account
          </Link>
        </p>
        <div className="flex flex-wrap items-center justify-center gap-4 text-xs">
          <Link href="/privacy" className="underline">
            Privacy &amp; Cookies
          </Link>
          <Link href="/terms" className="underline">
            Terms
          </Link>
          <CookiePreferencesButton className="underline" />
        </div>
      </div>
    </section>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-md py-12 text-center text-sm text-neutral-500">
          Loading sign-in form…
        </div>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
