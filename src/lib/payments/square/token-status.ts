import "server-only";

import type { SquareEnvironment } from "./oauth";
import { SQUARE_API_VERSION } from "./token";

export const REQUIRED_SQUARE_SCOPES = [
  "MERCHANT_PROFILE_READ",
  "PAYMENTS_READ",
  "ORDERS_READ",
  "CUSTOMERS_READ",
] as const;

export class SquareTokenStatusError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "INVALID_INPUT"
      | "NETWORK_ERROR"
      | "PROVIDER_ERROR"
      | "INVALID_RESPONSE"
      | "APPLICATION_MISMATCH"
      | "MERCHANT_MISMATCH"
      | "MISSING_SCOPES"
  ) {
    super(message);
    this.name = "SquareTokenStatusError";
  }
}

interface SquareTokenStatusResponse {
  client_id?: unknown;
  merchant_id?: unknown;
  scopes?: unknown;
  expires_at?: unknown;
}

const API_HOSTS: Record<SquareEnvironment, string> = {
  sandbox: "connect.squareupsandbox.com",
  production: "connect.squareup.com",
};

function isRecord(
  value: unknown
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

export async function verifySquareTokenStatus(
  accessToken: string,
  expectedApplicationId: string,
  expectedMerchantId: string,
  environment: SquareEnvironment
): Promise<{
  applicationId: string;
  merchantId: string;
  scopes: string[];
  expiresAt: string | null;
}> {
  if (
    typeof accessToken !== "string" ||
    accessToken.trim().length < 2 ||
    accessToken.length > 1024 ||
    typeof expectedApplicationId !== "string" ||
    !expectedApplicationId.trim() ||
    expectedApplicationId.length > 191 ||
    typeof expectedMerchantId !== "string" ||
    expectedMerchantId.trim().length < 8 ||
    expectedMerchantId.length > 191 ||
    (environment !== "sandbox" && environment !== "production")
  ) {
    throw new SquareTokenStatusError(
      "Valid Square token verification details are required.",
      "INVALID_INPUT"
    );
  }

  const protocol = "https" + ":" + "/".repeat(2);
  const endpoint =
    protocol + API_HOSTS[environment] + "/oauth2/token/status";

  let response: Response;

  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Square-Version": SQUARE_API_VERSION,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({}),
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new SquareTokenStatusError(
      "Unable to contact Square token verification service.",
      "NETWORK_ERROR"
    );
  }

  let payload: unknown;

  try {
    payload = await response.json();
  } catch {
    throw new SquareTokenStatusError(
      "Square returned an invalid token status response.",
      "INVALID_RESPONSE"
    );
  }

  if (!response.ok) {
    throw new SquareTokenStatusError(
      "Square could not verify the authorization token.",
      "PROVIDER_ERROR"
    );
  }

  if (!isRecord(payload)) {
    throw new SquareTokenStatusError(
      "Square returned incomplete token status details.",
      "INVALID_RESPONSE"
    );
  }

  const status = payload as SquareTokenStatusResponse;

  if (
    typeof status.client_id !== "string" ||
    typeof status.merchant_id !== "string" ||
    !Array.isArray(status.scopes) ||
    !status.scopes.every((scope) => typeof scope === "string") ||
    typeof status.expires_at !== "string" ||
    (
      status.expires_at !== "" &&
      (
        !Number.isFinite(Date.parse(status.expires_at)) ||
        Date.parse(status.expires_at) <= Date.now()
      )
    )
  ) {
    throw new SquareTokenStatusError(
      "Square returned incomplete or invalid token status details.",
      "INVALID_RESPONSE"
    );
  }

  if (status.client_id !== expectedApplicationId) {
    throw new SquareTokenStatusError(
      "The Square token belongs to a different application.",
      "APPLICATION_MISMATCH"
    );
  }

  if (status.merchant_id !== expectedMerchantId) {
    throw new SquareTokenStatusError(
      "The Square token belongs to a different merchant.",
      "MERCHANT_MISMATCH"
    );
  }

  const grantedScopes = [...new Set(status.scopes as string[])];
  const missingScopes = REQUIRED_SQUARE_SCOPES.filter(
    (scope) => !grantedScopes.includes(scope)
  );

  if (missingScopes.length > 0) {
    throw new SquareTokenStatusError(
      "The Square authorization did not grant all required permissions.",
      "MISSING_SCOPES"
    );
  }

  return {
    applicationId: status.client_id,
    merchantId: status.merchant_id,
    scopes: grantedScopes,
    expiresAt: status.expires_at === "" ? null : status.expires_at,
  };
}
