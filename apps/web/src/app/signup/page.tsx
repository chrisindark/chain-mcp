"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";

import { CookiePreferencesButton } from "@/components/cookie-consent-banner";
import { buildAuthCallbackUrl, validateNewPassword } from "@/lib/auth";
import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";

export default function SignupPage() {
  const router = useRouter();
  const emailId = useId();
  const passwordId = useId();
  const helpId = useId();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [maybeExisting, setMaybeExisting] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendError, setResendError] = useState<string | null>(null);
  const [resendNotice, setResendNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setResendError(null);
    setResendNotice(null);
    setMaybeExisting(false);

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError(
        "Supabase Auth is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.",
      );
      return;
    }

    const passwordError = validateNewPassword(password);
    if (passwordError) {
      setError(passwordError);
      return;
    }

    setBusy(true);
    try {
      const normalizedEmail = email.trim();
      const { data: signUpData, error: signUpError } =
        await supabase.auth.signUp({
          email: normalizedEmail,
          password,
          options: {
            emailRedirectTo: buildAuthCallbackUrl(
              window.location.origin,
              "/dashboard",
            ),
          },
        });
      if (signUpError) {
        setError(signUpError.message);
        return;
      }
      if (signUpData.session) {
        router.push("/dashboard");
        router.refresh();
        return;
      }
      setMaybeExisting(
        Boolean(
          signUpData.user &&
          Array.isArray(signUpData.user.identities) &&
          signUpData.user.identities.length === 0,
        ),
      );
      setSentTo(normalizedEmail);
    } finally {
      setBusy(false);
    }
  }

  async function handleResendConfirmation() {
    if (!sentTo) return;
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
        email: sentTo,
        options: {
          emailRedirectTo: buildAuthCallbackUrl(
            window.location.origin,
            "/dashboard",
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
        <h1 className="text-2xl font-semibold tracking-tight">
          Create your account
        </h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Start curating OpenAPI contracts and exporting standalone MCP servers.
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
        {sentTo ? (
          <div role="status" className="space-y-3 text-center">
            <h2 className="text-base font-semibold">Check your email</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              {maybeExisting
                ? "If an account already exists for "
                : "We sent a confirmation link to "}
              <span className="font-medium text-neutral-950 dark:text-white">
                {sentTo}
              </span>
              {maybeExisting
                ? ", sign in instead or resend the confirmation email if you have not verified it yet."
                : ". Open it to activate your account and continue to the dashboard."}
            </p>
            <div className="flex flex-col items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleResendConfirmation()}
                disabled={resending}
                className="rounded-lg border border-primary/40 bg-primary/10 px-4 py-2 text-xs font-medium text-primary hover:bg-primary/15 disabled:opacity-60"
              >
                {resending
                  ? "Sending confirmation email…"
                  : "Resend confirmation email"}
              </button>
              {resendNotice ? (
                <p
                  role="status"
                  className="text-xs text-emerald-700 dark:text-emerald-400"
                >
                  {resendNotice}
                </p>
              ) : null}
              {resendError ? (
                <p
                  role="alert"
                  className="text-xs text-red-700 dark:text-red-400"
                >
                  {resendError}
                </p>
              ) : null}
            </div>
            <Link
              href="/login"
              className="inline-block pt-1 text-xs font-medium text-primary underline"
            >
              Return to Sign in
            </Link>
          </div>
        ) : (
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
                }}
                className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor={passwordId}
                  className="block text-sm font-medium"
                >
                  Password
                </label>
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-pressed={showPassword}
                  className="text-xs underline text-neutral-600 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-white"
                >
                  {showPassword ? "Hide password" : "Show password"}
                </button>
              </div>
              <input
                id={passwordId}
                name="new-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                enterKeyHint="done"
                minLength={8}
                required
                aria-describedby={helpId}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (error) setError(null);
                }}
                className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
              />
              <p
                id={helpId}
                className="text-xs text-neutral-500 dark:text-neutral-400"
              >
                Use at least 8 characters. Password managers can autofill a
                strong password.
              </p>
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
              {busy ? "Creating account…" : "Create account"}
            </button>
          </form>
        )}
      </div>

      <div className="space-y-3 text-center text-sm text-neutral-600 dark:text-neutral-400">
        <p>
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-primary underline">
            Sign in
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
