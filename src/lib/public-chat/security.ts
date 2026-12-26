import "server-only";

import {
  createHash,
  createHmac,
  randomBytes,
} from "node:crypto";

/**
 * Generates a cryptographically secure anonymous session token.
 * The raw token is returned only once to the browser.
 */
export function createPublicSessionToken(): string {
  return randomBytes(32).toString("hex");
}

/**
 * Stores only the SHA-256 hash of a session token.
 */
export function hashPublicSessionToken(token: string): string {
  return createHash("sha256")
    .update(token, "utf8")
    .digest("hex");
}

/**
 * Creates a business-scoped, pseudonymous visitor identifier.
 * HMAC prevents straightforward recovery of visitor IP addresses.
 */
export function hashRateLimitIdentifier(
  businessId: string,
  visitorIdentifier: string,
  secret: string
): string {
  if (!businessId || !visitorIdentifier || !secret) {
    throw new Error("Rate-limit identifier configuration is incomplete.");
  }

  return createHmac("sha256", secret)
    .update(`${businessId}:${visitorIdentifier}`, "utf8")
    .digest("hex");
}

/**
 * Validates an incoming browser Origin against a business allowlist.
 * Matching is exact after URL origin normalization.
 */
export function isAllowedPublicChatOrigin(
  requestOrigin: string | null,
  allowedOrigins: string[]
): boolean {
  if (!requestOrigin || !Array.isArray(allowedOrigins)) {
    return false;
  }

  let normalizedRequestOrigin: string;

  try {
    const parsed = new URL(requestOrigin);

    if (
      !["https:", "http:"].includes(parsed.protocol) ||
      parsed.origin !== requestOrigin
    ) {
      return false;
    }

    normalizedRequestOrigin = parsed.origin;
  } catch {
    return false;
  }

  return allowedOrigins.some((allowedOrigin) => {
    try {
      const parsed = new URL(allowedOrigin);

      return (
        ["https:", "http:"].includes(parsed.protocol) &&
        parsed.origin === allowedOrigin &&
        parsed.origin === normalizedRequestOrigin
      );
    } catch {
      return false;
    }
  });
}