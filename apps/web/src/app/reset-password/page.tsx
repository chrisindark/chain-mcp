"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent } from "react";

import { CookiePreferencesButton } from "@/components/cookie-consent-banner";
import { validateNewPassword } from "@/lib/auth";
import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";

export default function ResetPasswordPage() {
  const router = useRouter();
  const passwordId = useId();
  const helpId = useId();
  const toggleWarningId = useId();

  const [checking, setChecking] = useState(true);
  const [hasSession, setHasSession] = useState(false);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setChecking(false);
      return;
    }
    void supabase.auth.getUser().then(({ data, error: userError }) => {
      setHasSession(!userError && Boolean(data.user));
      setChecking(false);
    });
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!isSupabaseConfigured) {
      setError("Supabase environment variables are not configured.");
      return;
    }
    const validationError = validateNewPassword(password);
    if (validationError) {
      setError(validationError);
      return;
    }

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError("Supabase environment variables are not configured.");
      return;
    }

    setBusy(true);
    try {
      const { error: updateError } = await supabase.auth.updateUser({
        password,
      });
      if (updateError) {
        setError(updateError.message);
        return;
      }
      setSuccess(true);
      setTimeout(() => {
        router.push("/settings");
      }, 1500);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto max-w-md space-y-6 py-8 pb-24">
      <div className="space-y-2 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">
          Set a new password
        </h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Choose a strong password for your ChainMcp account.
        </p>
      </div>

      <div className="rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
        {success ? (
          <div role="status" className="space-y-2 text-center">
            <h2 className="text-base font-semibold">Password updated</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Redirecting you to your account settings…
            </p>
          </div>
        ) : !checking && !hasSession ? (
          <div className="space-y-4 text-center">
            <p
              role="alert"
              className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-left text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
            >
              Open the password recovery link sent to your email to verify your
              session before updating your password.
            </p>
            <Link
              href="/forgot-password"
              className="inline-block text-xs font-medium underline"
            >
              Request a new reset link
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor={passwordId}
                  className="block text-sm font-medium"
                >
                  New password
                </label>
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-pressed={showPassword}
                  aria-describedby={toggleWarningId}
                  className="text-xs underline text-neutral-600 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-white"
                >
                  {showPassword ? "Hide password" : "Show password"}
                </button>
                <span id={toggleWarningId} className="sr-only">
                  Warning: toggling this displays your password on screen.
                </span>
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
                Must be at least 8 characters.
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
              disabled={busy || checking}
              className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
            >
              {busy ? "Updating password…" : "Update password"}
            </button>
          </form>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-center gap-4 text-xs text-neutral-600 dark:text-neutral-400">
        <Link href="/privacy" className="underline">
          Privacy &amp; Cookies
        </Link>
        <CookiePreferencesButton className="underline" />
      </div>
    </section>
  );
}
