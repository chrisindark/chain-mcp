import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

import {
  isSupabaseConfigured,
  supabaseCookieOptions,
  supabasePublicKey,
  supabaseUrl,
} from "@/lib/supabase/config";

export async function createSupabaseServerClient(): Promise<SupabaseClient | null> {
  if (!isSupabaseConfigured) {
    return null;
  }

  const cookieStore = await cookies();
  return createServerClient(supabaseUrl, supabasePublicKey, {
    cookieOptions: supabaseCookieOptions,
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component; src/proxy.ts refreshes cookies.
        }
      },
    },
  });
}
