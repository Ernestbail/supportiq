import { createHash } from "node:crypto";
import { connection } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";
import { getSquareOAuthConfig } from "@/lib/payments/square/oauth";
import { exchangeSquareAuthorizationCode } from "@/lib/payments/square/token";
import { verifySquareTokenStatus } from "@/lib/payments/square/token-status";
import { verifySquareMerchant } from "@/lib/payments/square/merchant";

const STATE_PATTERN = /^[0-9a-f]{64}$/;

function redirectWithStatus(redirectUri: string, status: string) {
  const destination = new URL("/", redirectUri);
  destination.searchParams.set("paymentConnection", status);

  return new Response(null, {
    status: 303,
    headers: {
      Location: destination.toString(),
      "Cache-Control": "no-store",
      Pragma: "no-cache",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export async function GET(request: Request) {
  // OAuth callbacks must execute for each incoming request.
  await connection();

  let config: ReturnType<typeof getSquareOAuthConfig>;

  try {
    config = getSquareOAuthConfig();
  } catch {
    console.error("Square OAuth callback configuration is unavailable.");
    return new Response("Square authorization is temporarily unavailable.", {
      status: 503,
      headers: {
        "Cache-Control": "no-store",
        Pragma: "no-cache",
        "Referrer-Policy": "no-referrer",
      },
    });
  }

  const url = new URL(request.url);
  const errors = url.searchParams.getAll("error");
  const codes = url.searchParams.getAll("code");
  const states = url.searchParams.getAll("state");
  const hasProviderErrorDetails =
    url.searchParams.has("error_description") ||
    url.searchParams.has("error_uri");

  if (
    errors.length > 1 ||
    codes.length !== 1 ||
    states.length !== 1 ||
    errors.length > 0 ||
    hasProviderErrorDetails
  ) {
    return redirectWithStatus(config.redirectUri, "error");
  }

  const code = codes[0];
  const state = states[0];

  if (!code || !state || !STATE_PATTERN.test(state)) {
    return redirectWithStatus(config.redirectUri, "error");
  }

  try {
    const stateHash = createHash("sha256")
      .update(state, "utf8")
      .digest("hex");

    const exchange = await exchangeSquareAuthorizationCode(code);

    await verifySquareTokenStatus(
      exchange.credential.access_token,
      config.applicationId,
      exchange.merchantId,
      config.environment
    );

    const merchant = await verifySquareMerchant(
      exchange.credential.access_token,
      exchange.merchantId,
      config.environment
    );

    if (merchant.merchantId !== exchange.merchantId) {
      throw new Error("Square merchant verification failed.");
    }

    const admin = createAdminClient();

    const { error } = await admin.rpc(
      "complete_business_payment_connection",
      {
        p_state_hash: stateHash,
        p_provider: "square",
        p_external_account_id: exchange.merchantId,
        p_credential: exchange.credential,
      }
    );

    if (error) {
      throw new Error("Payment connection completion failed.");
    }

    return redirectWithStatus(config.redirectUri, "connected");
  } catch {
    console.error("Square OAuth callback could not complete.");
    return redirectWithStatus(config.redirectUri, "error");
  }
}
