"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

import { acceptTenantInvite } from "@/lib/api";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

function AcceptInviteContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token")?.trim() ?? "";

  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setCheckingAuth(false);
      return;
    }
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError("Supabase Auth is not configured.");
      setCheckingAuth(false);
      return;
    }
    void supabase.auth
      .getUser()
      .then(async ({ data: userData, error: userError }) => {
        if (userError || !userData.user) {
          const next = `/invite/accept?token=${encodeURIComponent(token)}`;
          router.replace(`/login?next=${encodeURIComponent(next)}`);
          return;
        }
        const { data } = await supabase.auth.getSession();
        const sessionToken = data.session?.access_token ?? null;
        if (!sessionToken) {
          const next = `/invite/accept?token=${encodeURIComponent(token)}`;
          router.replace(`/login?next=${encodeURIComponent(next)}`);
          return;
        }
        setUserEmail(userData.user.email ?? null);
        setAccessToken(sessionToken);
        setCheckingAuth(false);
      });
  }, [router, token]);

  async function handleAccept() {
    if (!accessToken || !token) return;
    setBusy(true);
    setError(null);
    try {
      await acceptTenantInvite(accessToken, token);
      router.replace("/dashboard");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto max-w-md space-y-6 py-10">
      <div className="space-y-2 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">
          Organization invitation
        </h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Join a ChainMcp organization to collaborate on API contracts and MCP
          bundles.
        </p>
      </div>

      <div className="space-y-4 rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
        {!token ? (
          <p role="alert" className="text-sm text-red-700 dark:text-red-400">
            This invitation link is missing its token. Ask an organization owner
            or admin for a new link.
          </p>
        ) : checkingAuth ? (
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            Checking your session…
          </p>
        ) : (
          <>
            {userEmail ? (
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                Accepting as{" "}
                <span className="font-medium text-neutral-950 dark:text-white">
                  {userEmail}
                </span>
              </p>
            ) : null}

            {error ? (
              <p
                role="alert"
                className="rounded-lg border border-red-300 bg-red-50 p-2.5 text-xs text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
              >
                {error}
              </p>
            ) : null}

            <button
              type="button"
              disabled={busy || !accessToken}
              onClick={() => void handleAccept()}
              className="w-full rounded-lg bg-neutral-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-60 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-white"
            >
              {busy ? "Joining…" : "Accept invitation"}
            </button>
          </>
        )}

        <div className="text-center text-xs">
          <Link href="/dashboard" className="underline">
            Go to Dashboard
          </Link>
        </div>
      </div>
    </section>
  );
}

export default function AcceptInvitePage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-md py-12 text-center text-sm text-neutral-500">
          Loading invitation…
        </div>
      }
    >
      <AcceptInviteContent />
    </Suspense>
  );
}
