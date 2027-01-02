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

export default function SettingsPage() {
  const router = useRouter();
  const passwordId = useId();
  const helpId = useId();

  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwSuccess, setPwSuccess] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    void supabase.auth.getUser().then(({ data, error }) => {
      if (error || !data.user) {
        router.push("/login?next=/settings");
        return;
      }
      setUserEmail(data.user.email ?? null);
    });
  }, [router]);

  async function handleChangePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPwError(null);
    setPwSuccess(false);

    if (!isSupabaseConfigured) {
      setPwError("Supabase environment variables are not configured.");
      return;
    }
    const validationError = validateNewPassword(newPassword);
    if (validationError) {
      setPwError(validationError);
      return;
    }

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setPwError("Supabase environment variables are not configured.");
      return;
    }

    setBusy(true);
    try {
      const { error } = await supabase.auth.updateUser({
        password: newPassword,
      });
      if (error) {
        setPwError(error.message);
        return;
      }
      setNewPassword("");
      setPwSuccess(true);
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    const supabase = getSupabaseBrowserClient();
    if (supabase) {
      await supabase.auth.signOut({ scope: "local" });
    }
    router.push("/login");
    router.refresh();
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6 pb-16">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            Manage your account security and privacy preferences.
          </p>
        </div>
        <Link
          href="/dashboard"
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm hover:border-primary/40 hover:bg-accent dark:border-neutral-700 dark:hover:border-primary/40 dark:hover:bg-accent"
        >
          Back to Dashboard
        </Link>
      </div>

      <section className="space-y-3 rounded-xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
        <h2 className="text-base font-semibold">Account</h2>
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="text-neutral-600 dark:text-neutral-400">
            Signed in as{" "}
            <span className="font-medium text-neutral-950 dark:text-white">
              {userEmail ?? "loading…"}
            </span>
          </p>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium hover:border-primary/40 hover:bg-accent dark:border-neutral-700 dark:hover:border-primary/40 dark:hover:bg-accent"
          >
            Sign out
          </button>
        </div>
      </section>

      <section className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
        <div className="space-y-1">
          <h2 className="text-base font-semibold">Change password</h2>
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Update the password for your Supabase Auth account. Forgotten it?{" "}
            <Link href="/forgot-password" className="text-primary underline">
              Send a reset email
            </Link>
            .
          </p>
        </div>

        <form onSubmit={handleChangePassword} className="space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor={passwordId} className="block text-sm font-medium">
                New password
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
              value={newPassword}
              onChange={(event) => {
                setNewPassword(event.target.value);
                if (pwError) setPwError(null);
                if (pwSuccess) setPwSuccess(false);
              }}
              className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            />
            <p
              id={helpId}
              className="text-xs text-neutral-500 dark:text-neutral-400"
            >
              At least 8 characters.
            </p>
          </div>

          {pwError ? (
            <p role="alert" className="text-xs text-red-700 dark:text-red-400">
              {pwError}
            </p>
          ) : null}
          {pwSuccess ? (
            <p
              role="status"
              className="text-xs text-emerald-700 dark:text-emerald-400"
            >
              Password updated successfully.
            </p>
          ) : null}

          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
          >
            {busy ? "Updating…" : "Update password"}
          </button>
        </form>
      </section>

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-white p-5 text-sm dark:border-neutral-800 dark:bg-neutral-900">
        <div>
          <h2 className="text-base font-semibold">Privacy &amp; Cookies</h2>
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Review cookies, Postgres/Redis data handling, and opt-in Vercel
            analytics.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <Link href="/privacy" className="underline">
            Privacy &amp; Cookies
          </Link>
          <CookiePreferencesButton className="rounded-md border border-neutral-300 px-3 py-1.5 font-medium hover:border-primary/40 hover:bg-accent dark:border-neutral-700 dark:hover:border-primary/40 dark:hover:bg-accent" />
        </div>
      </section>
    </div>
  );
}
