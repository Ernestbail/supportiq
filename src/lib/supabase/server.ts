import "server-only";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { getSupabasePublicConfig } from "./env";

/**
 * Creates a Supabase client for Server Components, Server Actions,
 * and Route Handlers.
 *
 * A new client is created for each request so user sessions are
 * never accidentally shared between requests.
 */
export async function createClient() {
  const cookieStore = await cookies();
  const { url, publishableKey } = getSupabasePublicConfig();

  return createServerClient(url, publishableKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },

      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          // Server Components cannot write response cookies.
          // The root Proxy handles session refresh for these requests.
          // Server Actions and Route Handlers can write cookies normally.
        }
      },
    },
  });
}
