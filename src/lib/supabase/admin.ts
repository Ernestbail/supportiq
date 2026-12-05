import "server-only";

import { createClient } from "@supabase/supabase-js";
import { getSupabasePublicConfig } from "./env";

/**
 * Creates a privileged Supabase client for trusted server operations.
 *
 * IMPORTANT:
 * - Never import this file into client components.
 * - Never expose the secret key to the browser.
 * - Authenticate and authorize users before using this client.
 * - This client bypasses Row Level Security.
 */
export function createAdminClient() {
  const { url } = getSupabasePublicConfig();
  const secretKey = process.env.SUPABASE_SECRET_KEY;

  if (!secretKey) {
    throw new Error("SUPABASE_SECRET_KEY is missing.");
  }

  return createClient(url, secretKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
