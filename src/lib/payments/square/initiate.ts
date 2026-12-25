import "server-only";

import { createHash, randomBytes } from "node:crypto";

import {
  authorizeBusinessAccess,
  BusinessAuthorizationError,
} from "../authorization";

import { createAdminClient } from "@/lib/supabase/admin";

import { buildSquareAuthorizationUrl } from "./oauth";

const OAUTH_STATE_LIFETIME_MS = 10 * 60 * 1000;

export class SquareOAuthInitiationError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 401 | 403 | 500
  ) {
    super(message);
    this.name = "SquareOAuthInitiationError";
  }
}

export interface SquareOAuthInitiationResult {
  connectionId: string;
  authorizationUrl: string;
}

export async function initiateSquareOAuth(
  businessId: string
): Promise<SquareOAuthInitiationResult> {
  let access;

  try {
    access = await authorizeBusinessAccess(businessId);
  } catch (error) {
    if (error instanceof BusinessAuthorizationError) {
      if (error.status === 400) {
        throw new SquareOAuthInitiationError(
          "A valid business ID is required.",
          400
        );
      }

      if (error.status === 401) {
        throw new SquareOAuthInitiationError(
          "Authentication is required.",
          401
        );
      }

      if (error.status === 403) {
        throw new SquareOAuthInitiationError(
          "Only business owners and admins can connect payment accounts.",
          403
        );
      }

      throw new SquareOAuthInitiationError(
        "Unable to verify business permissions.",
        500
      );
    }

    throw error;
  }

  // Generate a cryptographically secure, single-use state token.
  const rawState = randomBytes(32).toString("hex");

  const stateHash = createHash("sha256")
    .update(rawState)
    .digest("hex");

  const expiresAt = new Date(
    Date.now() + OAUTH_STATE_LIFETIME_MS
  ).toISOString();

  // Validate provider configuration before creating database records.
  let authorizationUrl: string;

  try {
    authorizationUrl = buildSquareAuthorizationUrl(rawState);
  } catch {
    throw new SquareOAuthInitiationError(
      "Square authorization is currently unavailable.",
      500
    );
  }

  // Create the pending connection and hashed state atomically.
  const admin = createAdminClient();

  const { data: connectionId, error: databaseError } = await admin.rpc(
    "create_payment_oauth_state",
    {
      p_business_id: access.businessId,
      p_provider: "square",
      p_actor_user_id: access.userId,
      p_state_hash: stateHash,
      p_expires_at: expiresAt,
    }
  );

  if (
    databaseError ||
    typeof connectionId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(connectionId)
  ) {
    throw new SquareOAuthInitiationError(
      "Unable to start Square authorization. Please try again.",
      500
    );
  }

  return {
    connectionId,
    authorizationUrl,
  };
}
