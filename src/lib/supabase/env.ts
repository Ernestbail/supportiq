/**
 * Validates and returns the public Supabase connection settings.
 *
 * These values identify the Supabase project. They are not secret
 * credentials; database security must be enforced through RLS.
 */
export function getSupabasePublicConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !publishableKey) {
    throw new Error(
      "Supabase configuration is missing. Check .env.local."
    );
  }

  try {
    const parsedUrl = new URL(url);

    if (!["https:", "http:"].includes(parsedUrl.protocol)) {
      throw new Error("Invalid protocol");
    }
  } catch {
    throw new Error(
      "NEXT_PUBLIC_SUPABASE_URL must be a valid HTTP or HTTPS URL."
    );
  }

  return { url, publishableKey };
}
