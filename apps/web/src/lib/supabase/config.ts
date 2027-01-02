import type { CookieOptionsWithName } from "@supabase/ssr";
import { publicEnv } from "../env";

export const DEFAULT_SUPABASE_AUTH_COOKIE_NAME = "sb-chain-mcp-auth-token";

const VALID_COOKIE_NAME = /^[A-Za-z0-9._-]+$/;

/**
 * Resolves the app-specific Supabase Auth cookie prefix so ChainMcp stays
 * isolated from other apps (such as Echo-Gate) that share the same Supabase
 * project, especially across localhost ports.
 */
export function resolveSupabaseAuthCookieName(
  candidate?: string | undefined,
): string {
  const trimmed = candidate?.trim();
  if (!trimmed || !VALID_COOKIE_NAME.test(trimmed)) {
    return DEFAULT_SUPABASE_AUTH_COOKIE_NAME;
  }
  return trimmed;
}

export const supabaseUrl = publicEnv.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";

export const supabasePublicKey =
  publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
  publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
  "";

export const isSupabaseConfigured = Boolean(supabaseUrl && supabasePublicKey);

export const SUPABASE_AUTH_COOKIE_NAME = resolveSupabaseAuthCookieName(
  publicEnv.NEXT_PUBLIC_SUPABASE_COOKIE_NAME,
);

/**
 * Host-only cookie options (no `domain`) scoped specifically to ChainMcp.
 */
export const supabaseCookieOptions: CookieOptionsWithName = {
  name: SUPABASE_AUTH_COOKIE_NAME,
  path: "/",
  sameSite: "lax",
};
