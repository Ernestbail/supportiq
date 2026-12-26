import "server-only";

import { isIP } from "node:net";

/**
 * Returns a trusted, temporary visitor identifier.
 *
 * The caller must hash this value before storing or logging it.
 */
export function getPublicChatVisitorIdentifier(
  request: Request
): string {
  // All local development traffic shares one rate-limit bucket.
  if (process.env.NODE_ENV === "development") {
    return "local-development";
  }

  // Only trust Vercel's header when deployed directly on Vercel.
  if (process.env.VERCEL !== "1") {
    throw new Error(
      "No trusted visitor IP provider is configured."
    );
  }

  const forwardedFor = request.headers.get("x-forwarded-for");

  if (!forwardedFor) {
    throw new Error("Trusted visitor IP is unavailable.");
  }

  const ip = forwardedFor.trim();

  // Vercel should provide one address. Reject proxy chains.
  if (ip.includes(",") || isIP(ip) === 0) {
    throw new Error("Invalid trusted visitor IP.");
  }

  return ip;
}