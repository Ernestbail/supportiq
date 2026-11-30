import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getSupabasePublicConfig } from "./env";

/**
 * Refreshes the Supabase authentication session before a request
 * reaches the application.
 *
 * Updated cookies are written to both the request and response so
 * Server Components and the browser receive the refreshed session.
 */
export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  const { url, publishableKey } = getSupabasePublicConfig();

  const supabase = createServerClient(url, publishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },

      setAll(cookiesToSet, headers) {
        // Update the cookies available to downstream server code.
        cookiesToSet.forEach(({ name, value }) => {
          request.cookies.set(name, value);
        });

        // Rebuild the response so refreshed cookies are preserved.
        supabaseResponse = NextResponse.next({
          request,
        });

        // Send refreshed cookies back to the browser.
        cookiesToSet.forEach(({ name, value, options }) => {
          supabaseResponse.cookies.set(name, value, options);
        });

        // Prevent shared caches from storing authenticated responses.
        Object.entries(headers).forEach(([name, value]) => {
          supabaseResponse.headers.set(name, value);
        });
      },
    },
  });

  // Verify claims and refresh the session when necessary.
  // Do not use a cookie alone as proof of authentication.
  await supabase.auth.getClaims();

  return supabaseResponse;
}
