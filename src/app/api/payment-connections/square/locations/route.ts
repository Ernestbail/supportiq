import { NextRequest, NextResponse } from "next/server";
import {
  authorizeBusinessAccess,
  BusinessAuthorizationError,
} from "@/lib/payments/authorization";
import { getPaymentProviderCredential } from "@/lib/payments/credentials";
import { getSquareOAuthConfig } from "@/lib/payments/square/oauth";
import { verifySquareTokenStatus } from "@/lib/payments/square/token-status";
import { listSquareLocations } from "@/lib/payments/square/merchant";
import { createAdminClient } from "@/lib/supabase/admin";


function jsonResponse(
  body: Record<string, unknown>,
  status = 200
) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store, no-cache, max-age=0",
      Pragma: "no-cache",
      Vary: "Cookie",
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export async function GET(request: NextRequest) {
  let failureStage = "supabase_client";

  try {
    const businessId = request.nextUrl.searchParams.get("businessId");
    const connectionId = request.nextUrl.searchParams.get("connectionId");

    if (!businessId || !connectionId) {
      return jsonResponse({ error: "Invalid business or connection ID." }, 400);
    }

    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(connectionId)
    ) {
      return jsonResponse({ error: "Invalid business or connection ID." }, 400);
    }

    // Confirm the signed-in user is an owner or admin of this business.
    failureStage = "business_authorization";

    let access: Awaited<ReturnType<typeof authorizeBusinessAccess>>;

    try {
      access = await authorizeBusinessAccess(businessId);
    } catch (error) {
      if (error instanceof BusinessAuthorizationError) {
        if (error.status === 400) {
          return jsonResponse({ error: "Invalid business or connection ID." }, 400);
        }
        if (error.status === 401) {
          return jsonResponse({ error: "Authentication required." }, 401);
        }
        if (error.status === 403) {
          return jsonResponse({ error: "Business administrator access required." }, 403);
        }
        return jsonResponse({ error: "Unable to verify business access." }, 500);
      }

      throw error;
    }

    const supabase = access.supabase;

    // Confirm this exact connected Square account belongs to this business.
    failureStage = "payment_connection";
    const { data: connection, error: connectionError } = await supabase
      .from("business_payment_connections")
      .select("id,business_id,provider,status,external_account_id")
      .eq("id", connectionId)
      .eq("business_id", access.businessId)
      .maybeSingle();

    if (connectionError) {
      return jsonResponse({ error: "Unable to verify the payment connection." }, 500);
    }

    if (!connection) {
      return jsonResponse({ error: "Payment connection not found." }, 404);
    }

    if (connection.provider !== "square" || connection.status !== "connected") {
      return jsonResponse({ error: "This Square connection is not available." }, 409);
    }

    if (!isNonEmptyString(connection.external_account_id)) {
      return jsonResponse({ error: "The Square connection is incomplete." }, 409);
    }

    // Retrieve the credential only after business authorization succeeds.
    failureStage = "vault_credential_retrieval";
    const stored = await getPaymentProviderCredential(
      access.businessId,
      connectionId,
      "square"
    );

    if (
      stored.businessId !== access.businessId ||
      stored.connectionId !== connectionId ||
      stored.provider !== "square" ||
      stored.externalAccountId !== connection.external_account_id
    ) {
      return jsonResponse({ error: "The Square connection could not be verified." }, 409);
    }

    let credential: unknown;

    try {
      credential = JSON.parse(stored.credential);
    } catch {
      return jsonResponse({ error: "The stored Square credential is invalid." }, 409);
    }

    if (!isRecord(credential)) {
      return jsonResponse({ error: "The stored Square credential is invalid." }, 409);
    }

    const {
      provider,
      environment,
      application_id: applicationId,
      merchant_id: merchantId,
      access_token: accessToken,
      token_type: tokenType,
      expires_at: expiresAt,
    } = credential;

    if (
      provider !== "square" ||
      (environment !== "sandbox" && environment !== "production") ||
      !isNonEmptyString(applicationId) ||
      !isNonEmptyString(merchantId) ||
      !isNonEmptyString(accessToken) ||
      tokenType !== "bearer" ||
      typeof expiresAt !== "string" ||
      !Number.isFinite(Date.parse(expiresAt)) ||
      Date.parse(expiresAt) <= Date.now()
    ) {
      return jsonResponse({ error: "The Square credential is invalid or expired. Reconnect Square." }, 409);
    }

    failureStage = "square_oauth_configuration";
    const config = getSquareOAuthConfig();

    if (
      environment !== config.environment ||
      applicationId !== config.applicationId ||
      merchantId !== connection.external_account_id
    ) {
      return jsonResponse({ error: "The Square account does not match this connection." }, 409);
    }

    // Revalidate the token, application, merchant, expiry, and required scopes.
    failureStage = "square_token_status";
    await verifySquareTokenStatus(
      accessToken,
      config.applicationId,
      connection.external_account_id,
      environment
    );

    // Retrieve only the safe location fields returned by the Square helper.
    failureStage = "square_locations_api";
    const result = await listSquareLocations(accessToken, environment);

    return jsonResponse({ locations: result.locations });
  } catch (error) {
    const allowedCodes = [
      "INVALID_INPUT",
      "NETWORK_ERROR",
      "PROVIDER_ERROR",
      "INVALID_RESPONSE",
      "MERCHANT_MISMATCH",
    ];

    const code =
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      allowedCodes.includes(error.code)
        ? error.code
        : null;

    const httpStatus =
      error instanceof Error &&
      "httpStatus" in error &&
      typeof error.httpStatus === "number"
        ? error.httpStatus
        : null;

    console.error("[Square locations] Failed:", {
      stage: failureStage,
      code,
      httpStatus,
    });

    // Never log credentials, tokens, or raw provider error details.
    return jsonResponse(
      { error: "Unable to retrieve Square locations. Please try again or reconnect Square." },
      502
    );
  }
}


export async function POST(request: NextRequest) {
  let failureStage = "request_validation";

  try {
    const body: unknown = await request.json().catch(() => null);

    if (!isRecord(body)) {
      return jsonResponse({ error: "Invalid request body." }, 400);
    }

    const { businessId, connectionId, squareLocationId } = body;
    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    if (
      !isNonEmptyString(businessId) ||
      !uuidPattern.test(businessId) ||
      !isNonEmptyString(connectionId) ||
      !uuidPattern.test(connectionId) ||
      !isNonEmptyString(squareLocationId) ||
      squareLocationId.trim().length > 255
    ) {
      return jsonResponse({ error: "Invalid business, connection, or location ID." }, 400);
    }

    const selectedLocationId = squareLocationId.trim();

    failureStage = "business_authorization";
    let access: Awaited<ReturnType<typeof authorizeBusinessAccess>>;

    try {
      access = await authorizeBusinessAccess(businessId);
    } catch (error) {
      if (error instanceof BusinessAuthorizationError) {
        if (error.status === 400) {
          return jsonResponse({ error: "Invalid business or connection ID." }, 400);
        }
        if (error.status === 401) {
          return jsonResponse({ error: "Authentication required." }, 401);
        }
        if (error.status === 403) {
          return jsonResponse({ error: "Business administrator access required." }, 403);
        }
        return jsonResponse({ error: "Unable to verify business access." }, 500);
      }
      throw error;
    }

    failureStage = "payment_connection";
    const { data: connection, error: connectionError } = await access.supabase
      .from("business_payment_connections")
      .select("id,business_id,provider,status,external_account_id")
      .eq("id", connectionId)
      .eq("business_id", access.businessId)
      .maybeSingle();

    if (connectionError) {
      return jsonResponse({ error: "Unable to verify the payment connection." }, 500);
    }
    if (!connection) {
      return jsonResponse({ error: "Payment connection not found." }, 404);
    }
    if (connection.provider !== "square" || connection.status !== "connected") {
      return jsonResponse({ error: "This Square connection is not available." }, 409);
    }
    if (!isNonEmptyString(connection.external_account_id)) {
      return jsonResponse({ error: "The Square connection is incomplete." }, 409);
    }

    failureStage = "vault_credential_retrieval";
    const stored = await getPaymentProviderCredential(
      access.businessId,
      connectionId,
      "square"
    );

    if (
      stored.businessId !== access.businessId ||
      stored.connectionId !== connectionId ||
      stored.provider !== "square" ||
      stored.externalAccountId !== connection.external_account_id
    ) {
      return jsonResponse({ error: "The Square connection could not be verified." }, 409);
    }

    let credential: unknown;
    try {
      credential = JSON.parse(stored.credential);
    } catch {
      return jsonResponse({ error: "The stored Square credential is invalid." }, 409);
    }

    if (!isRecord(credential)) {
      return jsonResponse({ error: "The stored Square credential is invalid." }, 409);
    }

    const {
      provider,
      environment,
      application_id: applicationId,
      merchant_id: merchantId,
      access_token: accessToken,
      token_type: tokenType,
      expires_at: expiresAt,
    } = credential;

    if (
      provider !== "square" ||
      (environment !== "sandbox" && environment !== "production") ||
      !isNonEmptyString(applicationId) ||
      !isNonEmptyString(merchantId) ||
      !isNonEmptyString(accessToken) ||
      tokenType !== "bearer" ||
      typeof expiresAt !== "string" ||
      !Number.isFinite(Date.parse(expiresAt)) ||
      Date.parse(expiresAt) <= Date.now()
    ) {
      return jsonResponse(
        { error: "The Square credential is invalid or expired. Reconnect Square." },
        409
      );
    }

    failureStage = "square_oauth_configuration";
    const config = getSquareOAuthConfig();

    if (
      environment !== config.environment ||
      applicationId !== config.applicationId ||
      merchantId !== connection.external_account_id
    ) {
      return jsonResponse({ error: "The Square account does not match this connection." }, 409);
    }

    failureStage = "square_token_status";
    await verifySquareTokenStatus(
      accessToken,
      config.applicationId,
      connection.external_account_id,
      environment
    );

    failureStage = "square_locations_api";
    const result = await listSquareLocations(accessToken, environment);
    const selectedLocation = result.locations.find(
      (location) => location.id === selectedLocationId
    );

    if (!selectedLocation) {
      return jsonResponse(
        { error: "The selected location does not belong to this Square account." },
        404
      );
    }

    if (selectedLocation.status !== "ACTIVE") {
      return jsonResponse(
        { error: "The selected Square location is not active." },
        409
      );
    }

    // Use the privileged client only after business and Square authorization.
    failureStage = "location_mapping_save";
    const admin = createAdminClient();
    const { data: mapping, error: mappingError } = await admin
      .from("business_square_locations")
      .upsert(
        {
          business_id: access.businessId,
          connection_id: connectionId,
          provider: "square",
          square_location_id: selectedLocation.id,
          location_name: selectedLocation.name,
          is_active: true,
          deactivated_at: null,
        },
        { onConflict: "connection_id,square_location_id" }
      )
      .select("id,business_id,connection_id,square_location_id,location_name,is_active")
      .single();

    if (mappingError || !mapping) {
      return jsonResponse({ error: "Unable to save the selected Square location." }, 500);
    }

    return jsonResponse({ location: mapping }, 200);
  } catch (error) {
    const allowedCodes = [
      "INVALID_INPUT",
      "NETWORK_ERROR",
      "PROVIDER_ERROR",
      "INVALID_RESPONSE",
      "MERCHANT_MISMATCH",
    ];
    const code =
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      allowedCodes.includes(error.code)
        ? error.code
        : null;
    const httpStatus =
      error instanceof Error &&
      "httpStatus" in error &&
      typeof error.httpStatus === "number"
        ? error.httpStatus
        : null;

    console.error("[Square location selection] Failed:", {
      stage: failureStage,
      code,
      httpStatus,
    });

    return jsonResponse(
      { error: "Unable to save the Square location. Please try again or reconnect Square." },
      502
    );
  }
}
