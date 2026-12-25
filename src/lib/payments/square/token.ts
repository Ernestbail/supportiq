import "server-only";

import {
  getSquareOAuthConfig,
  SquareOAuthConfigurationError,
  type SquareEnvironment,
} from "./oauth";

export const SQUARE_API_VERSION = "2026-12-16";

export interface SquareTokenCredential {
  provider: "square";
  environment: SquareEnvironment;
  application_id: string;
  merchant_id: string;
  access_token: string;
  refresh_token: string;
  token_type: "bearer";
  expires_at: string;
}

export interface SquareTokenExchangeResult {
  merchantId: string;
  credential: SquareTokenCredential;
}

export class SquareTokenExchangeError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "INVALID_INPUT"
      | "CONFIGURATION_ERROR"
      | "PROVIDER_ERROR"
      | "INVALID_RESPONSE"
      | "NETWORK_ERROR"
  ) {
    super(message);
    this.name = "SquareTokenExchangeError";
  }
}

const TOKEN_ENDPOINTS: Record<SquareEnvironment, string> = {
  sandbox: "https://connect.squareupsandbox.com/oauth2/token",
  production: "https://connect.squareup.com/oauth2/token",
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

export async function exchangeSquareAuthorizationCode(
  authorizationCode: string
): Promise<SquareTokenExchangeResult> {
  if (
    typeof authorizationCode !== "string" ||
    authorizationCode.trim().length === 0 ||
    authorizationCode.length > 191
  ) {
    throw new SquareTokenExchangeError(
      "A valid Square authorization code is required.",
      "INVALID_INPUT"
    );
  }

  let config;

  try {
    config = getSquareOAuthConfig();
  } catch (error) {
    if (error instanceof SquareOAuthConfigurationError) {
      throw new SquareTokenExchangeError(
        "Square OAuth configuration is invalid.",
        "CONFIGURATION_ERROR"
      );
    }
    throw error;
  }

  let response: Response;

  try {
    response = await fetch(
      TOKEN_ENDPOINTS[config.environment],
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Square-Version": SQUARE_API_VERSION,
        },
        body: JSON.stringify({
          client_id: config.applicationId,
          client_secret: config.applicationSecret,
          code: authorizationCode,
          grant_type: "authorization_code",
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      }
    );
  } catch {
    throw new SquareTokenExchangeError(
      "Unable to contact Square token service.",
      "NETWORK_ERROR"
    );
  }

  let payload: unknown;

  try {
    payload = await response.json();
  } catch {
    throw new SquareTokenExchangeError(
      "Square returned an invalid token response.",
      "INVALID_RESPONSE"
    );
  }

  if (!response.ok) {
    throw new SquareTokenExchangeError(
      "Square could not authorize this payment connection.",
      "PROVIDER_ERROR"
    );
  }

  if (!isRecord(payload)) {
    throw new SquareTokenExchangeError(
      "Square returned an invalid token response.",
      "INVALID_RESPONSE"
    );
  }

  const {
    access_token,
    refresh_token,
    token_type,
    expires_at,
    merchant_id,
  } = payload;

  if (
    typeof access_token !== "string" ||
    access_token.length < 2 ||
    access_token.length > 1024 ||
    typeof refresh_token !== "string" ||
    refresh_token.length < 2 ||
    refresh_token.length > 1024 ||
    token_type !== "bearer" ||
    typeof expires_at !== "string" ||
    typeof merchant_id !== "string" ||
    merchant_id.length < 8 ||
    merchant_id.length > 191 ||
    !Number.isFinite(Date.parse(expires_at)) ||
    Date.parse(expires_at) <= Date.now()
  ) {
    throw new SquareTokenExchangeError(
      "Square returned incomplete or invalid token details.",
      "INVALID_RESPONSE"
    );
  }

  return {
    merchantId: merchant_id,
    credential: {
      provider: "square",
      environment: config.environment,
      application_id: config.applicationId,
      merchant_id,
      access_token,
      refresh_token,
      token_type,
      expires_at,
    },
  };
}
