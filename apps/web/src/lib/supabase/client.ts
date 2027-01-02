import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  isSupabaseConfigured,
  supabaseCookieOptions,
  supabasePublicKey,
  supabaseUrl,
} from "@/lib/supabase/config";

export { isSupabaseConfigured };

let browserClient: SupabaseClient | null = null;

export function getSupabaseBrowserClient(): SupabaseClient | null {
  if (!isSupabaseConfigured) {
    return null;
  }
  if (!browserClient) {
    browserClient = createBrowserClient(supabaseUrl, supabasePublicKey, {
      cookieOptions: supabaseCookieOptions,
    });
  }
  return browserClient;
}
