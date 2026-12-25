import "server-only";

import {
  authorizeBusinessAccess,
  BusinessAuthorizationError,
} from "@/lib/payments/authorization";
import {
  getPaymentProviderCredential,
  PaymentCredentialError,
} from "@/lib/payments/credentials";
import type { PaymentRecord } from "@/lib/payments/types";
import { getSquareOAuthConfig } from "./oauth";
import {
  getSquarePayment,
  SquarePaymentError,
} from "./payments";
import { verifySquareTokenStatus } from "./token-status";
import {
  assertSquarePaymentLocationAuthorized,
  SquareLocationAuthorizationError,
} from "./location-authorization";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class SquarePaymentRetrievalError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "INVALID_INPUT"
      | "NOT_AUTHORIZED"
      | "CONNECTION_UNAVAILABLE"
      | "CREDENTIAL_ERROR"
      | "TOKEN_INVALID"
      | "PAYMENT_NOT_FOUND"
      | "PROVIDER_ERROR"
      | "DATABASE_ERROR"
      | "INVALID_RESPONSE"
  ) {
    super(message);
    this.name = "SquarePaymentRetrievalError";
  }
}

function mapSquareStatus(status: string): PaymentRecord["status"] {
  switch (status) {
    case "PENDING":
      return "pending";
    case "APPROVED":
      return "authorized";
    case "COMPLETED":
      return "paid";
    case "CANCELED":
      return "cancelled";
    case "FAILED":
      return "failed";
    default:
      return "unknown";
  }
}

export async function retrieveSquarePayment(input: {
  businessId: string;
  connectionId: string;
  externalPaymentId: string;
}): Promise<PaymentRecord> {
  const { businessId, connectionId, externalPaymentId } = input;

  if (
    !UUID_PATTERN.test(businessId) ||
    !UUID_PATTERN.test(connectionId) ||
    typeof externalPaymentId !== "string" ||
    !externalPaymentId.trim() ||
    externalPaymentId.length > 192
  ) {
    throw new SquarePaymentRetrievalError(
      "Valid business, connection, and payment identifiers are required.",
      "INVALID_INPUT"
    );
  }

  let access: Awaited<ReturnType<typeof authorizeBusinessAccess>>;

  try {
    access = await authorizeBusinessAccess(businessId);
  } catch (error) {
    if (error instanceof BusinessAuthorizationError) {
      throw new SquarePaymentRetrievalError(
        "Business access is not authorized.",
        "NOT_AUTHORIZED"
      );
    }
    throw error;
  }

  const { data: connection, error: connectionError } = await access.supabase
    .from("business_payment_connections")
    .select("id, business_id, provider, status, external_account_id")
    .eq("id", connectionId)
    .eq("business_id", access.businessId)
    .eq("provider", "square")
    .eq("status", "connected")
    .maybeSingle();

  if (connectionError) {
    throw new SquarePaymentRetrievalError(
      "Unable to verify the Square connection.",
      "DATABASE_ERROR"
    );
  }

  if (
    !connection ||
    connection.business_id !== access.businessId ||
    connection.id !== connectionId ||
    connection.provider !== "square" ||
    connection.status !== "connected" ||
    typeof connection.external_account_id !== "string" ||
    !connection.external_account_id.trim()
  ) {
    throw new SquarePaymentRetrievalError(
      "The Square connection is unavailable.",
      "CONNECTION_UNAVAILABLE"
    );
  }

  let credentialResult;

  try {
    credentialResult = await getPaymentProviderCredential(
      access.businessId,
      connectionId,
      "square"
    );
  } catch (error) {
    if (error instanceof PaymentCredentialError) {
      throw new SquarePaymentRetrievalError(
        "The Square connection credentials are unavailable.",
        "CREDENTIAL_ERROR"
      );
    }
    throw error;
  }

  if (
    credentialResult.businessId !== access.businessId ||
    credentialResult.connectionId !== connectionId ||
    credentialResult.provider !== "square" ||
    credentialResult.externalAccountId !== connection.external_account_id
  ) {
    throw new SquarePaymentRetrievalError(
      "The Square connection credentials do not match the business account.",
      "CREDENTIAL_ERROR"
    );
  }

  let storedCredential: unknown;

  try {
    storedCredential = JSON.parse(credentialResult.credential);
  } catch {
    throw new SquarePaymentRetrievalError(
      "The stored Square credentials are invalid.",
      "CREDENTIAL_ERROR"
    );
  }

  if (!isRecord(storedCredential)) {
    throw new SquarePaymentRetrievalError(
      "The stored Square credentials are invalid.",
      "CREDENTIAL_ERROR"
    );
  }

  const {
    provider,
    environment,
    application_id: applicationId,
    merchant_id: merchantId,
    access_token: accessToken,
    token_type: tokenType,
    expires_at: expiresAt,
  } = storedCredential;

  if (
    provider !== "square" ||
    (environment !== "sandbox" && environment !== "production") ||
    typeof applicationId !== "string" ||
    typeof merchantId !== "string" ||
    typeof accessToken !== "string" ||
    typeof expiresAt !== "string" ||
    tokenType !== "bearer" ||
    !Number.isFinite(Date.parse(expiresAt)) ||
    Date.parse(expiresAt) <= Date.now() ||
    merchantId !== connection.external_account_id
  ) {
    throw new SquarePaymentRetrievalError(
      "The stored Square credentials are invalid or expired.",
      "CREDENTIAL_ERROR"
    );
  }

  let config;

  try {
    config = getSquareOAuthConfig();
  } catch {
    throw new SquarePaymentRetrievalError(
      "Square application configuration is unavailable.",
      "TOKEN_INVALID"
    );
  }

  if (applicationId !== config.applicationId) {
    throw new SquarePaymentRetrievalError(
      "The Square credentials do not match the configured application.",
      "TOKEN_INVALID"
    );
  }

  try {
    await verifySquareTokenStatus(
      accessToken,
      config.applicationId,
      connection.external_account_id,
      environment
    );
  } catch {
    throw new SquarePaymentRetrievalError(
      "Square authorization could not be verified.",
      "TOKEN_INVALID"
    );
  }

  let payment;

  try {
    payment = await getSquarePayment(
      accessToken,
      environment,
      externalPaymentId
    );
  } catch (error) {
    if (error instanceof SquarePaymentError) {
      if (error.code === "NOT_FOUND") {
        throw new SquarePaymentRetrievalError(
          "The requested Square payment was not found.",
          "PAYMENT_NOT_FOUND"
        );
      }

      if (error.code === "INVALID_RESPONSE") {
        throw new SquarePaymentRetrievalError(
          "Square returned an invalid payment response.",
          "INVALID_RESPONSE"
        );
      }
    }

    throw new SquarePaymentRetrievalError(
      "Unable to retrieve the Square payment.",
      "PROVIDER_ERROR"
    );
  }

  try {
    await assertSquarePaymentLocationAuthorized(
      access.businessId,
      connectionId,
      payment.locationId
    );
  } catch (error) {
    if (error instanceof SquareLocationAuthorizationError) {
      if (error.code === "DATABASE_ERROR") {
        throw new SquarePaymentRetrievalError(
          "Unable to verify the payment location.",
          "DATABASE_ERROR"
        );
      }

      throw new SquarePaymentRetrievalError(
        "The payment does not belong to an authorized business location.",
        "NOT_AUTHORIZED"
      );
    }
    throw error;
  }

  let status = mapSquareStatus(payment.status);

  if (
    payment.refundedAmountMinor > 0 &&
    payment.refundedAmountMinor < payment.amountMinor
  ) {
    status = "partially_refunded";
  } else if (
    payment.amountMinor > 0 &&
    payment.refundedAmountMinor >= payment.amountMinor
  ) {
    status = "refunded";
  }

  return {
    provider: "square",
    externalPaymentId: payment.id,
    externalOrderId: payment.orderId,
    externalCustomerId: payment.customerId,
    status,
    amountMinor: payment.amountMinor,
    refundedAmountMinor: payment.refundedAmountMinor,
    currency: payment.currency,
    paidAt: null,
  };
}
