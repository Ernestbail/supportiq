import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { hashRateLimitIdentifier } from "./security";

export type PublicChatRateLimitAction = "initialize" | "message";

const RATE_LIMITS: Record<
  PublicChatRateLimitAction,
  { maxRequests: number; windowSeconds: number }
> = {
  initialize: {
    maxRequests: 10,
    windowSeconds: 600,
  },
  message: {
    maxRequests: 30,
    windowSeconds: 60,
  },
};

export async function checkPublicChatRateLimit(
  businessId: string,
  visitorIdentifier: string,
  action: PublicChatRateLimitAction
): Promise<boolean> {
  if (!businessId || !visitorIdentifier) {
    throw new Error("Rate-limit identity is incomplete.");
  }

  const secret = process.env.SUPABASE_SECRET_KEY;

  if (!secret) {
    throw new Error("Rate-limit secret configuration is missing.");
  }

  const identifierHash = hashRateLimitIdentifier(
    businessId,
    visitorIdentifier,
    secret
  );

  const limits = RATE_LIMITS[action];

  const admin = createAdminClient();

  const { data, error } = await admin.rpc(
    "check_public_chat_rate_limit",
    {
      p_identifier_hash: identifierHash,
      p_action: action,
      p_max_requests: limits.maxRequests,
      p_window_seconds: limits.windowSeconds,
    }
  );

  if (error) {
    console.error("Public chat rate-limit check failed:", error.code);
    throw new Error("Unable to verify public chat request limit.");
  }

  if (typeof data !== "boolean") {
    throw new Error("Invalid public chat rate-limit response.");
  }

  return data;
}