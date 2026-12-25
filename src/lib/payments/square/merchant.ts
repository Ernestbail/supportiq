import "server-only";

import type { SquareEnvironment } from "./oauth";
import { SQUARE_API_VERSION } from "./token";

const API_HOSTS: Record<SquareEnvironment, string> = {
  sandbox: "connect.squareupsandbox.com",
  production: "connect.squareup.com",
};

export class SquareMerchantVerificationError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "INVALID_INPUT"
      | "NETWORK_ERROR"
      | "PROVIDER_ERROR"
      | "INVALID_RESPONSE"
      | "MERCHANT_MISMATCH",
    public readonly httpStatus?: number
  ) {
    super(message);
    this.name = "SquareMerchantVerificationError";
  }
}

interface SquareMerchantResponse {
  merchant?: {
    id?: unknown;
  };
}

function isRecord(
  value: unknown
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

export async function verifySquareMerchant(
  accessToken: string,
  expectedMerchantId: string,
  environment: SquareEnvironment
): Promise<{ merchantId: string }> {
  if (
    typeof accessToken !== "string" ||
    accessToken.trim().length < 2 ||
    accessToken.length > 1024 ||
    typeof expectedMerchantId !== "string" ||
    expectedMerchantId.trim().length < 8 ||
    expectedMerchantId.length > 191 ||
    (environment !== "sandbox" && environment !== "production")
  ) {
    throw new SquareMerchantVerificationError(
      "Valid Square merchant verification details are required.",
      "INVALID_INPUT"
    );
  }

  const protocol = "https" + ":" + "/".repeat(2);
  const endpoint =
    protocol +
    API_HOSTS[environment] +
    "/v2/merchants/" +
    encodeURIComponent(expectedMerchantId);

  let response: Response;

  try {
    response = await fetch(endpoint, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Square-Version": SQUARE_API_VERSION,
        Accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new SquareMerchantVerificationError(
      "Unable to contact Square merchant service.",
      "NETWORK_ERROR"
    );
  }

  let payload: unknown;

  try {
    payload = await response.json();
  } catch {
    throw new SquareMerchantVerificationError(
      "Square returned an invalid merchant response.",
      "INVALID_RESPONSE"
    );
  }

  if (!response.ok) {
    throw new SquareMerchantVerificationError(
      "Square could not verify this merchant account.",
      "PROVIDER_ERROR"
    );
  }

  if (!isRecord(payload) || !isRecord(payload.merchant)) {
    throw new SquareMerchantVerificationError(
      "Square returned incomplete merchant details.",
      "INVALID_RESPONSE"
    );
  }

  const merchant = payload.merchant as SquareMerchantResponse["merchant"];

  if (typeof merchant?.id !== "string" || !merchant.id.trim()) {
    throw new SquareMerchantVerificationError(
      "Square returned an invalid merchant identity.",
      "INVALID_RESPONSE"
    );
  }

  if (merchant.id !== expectedMerchantId) {
    throw new SquareMerchantVerificationError(
      "The verified Square merchant does not match the authorized account.",
      "MERCHANT_MISMATCH"
    );
  }

  return { merchantId: merchant.id };
}

export interface SquareLocation {
  id: string;
  name: string;
  status: string;
  address?: {
    addressLine1?: string;
    locality?: string;
    administrativeDistrictLevel1?: string;
    postalCode?: string;
    country?: string;
  };
}


export async function listSquareLocations(
  accessToken: string,
  environment: SquareEnvironment
): Promise<{ locations: SquareLocation[] }> {
  if (
    typeof accessToken !== "string" ||
    accessToken.trim().length < 2 ||
    accessToken.length > 1024 ||
    (environment !== "sandbox" && environment !== "production")
  ) {
    throw new SquareMerchantVerificationError(
      "Valid Square location retrieval details are required.",
      "INVALID_INPUT"
    );
  }

  const endpoint =
    "https://" + API_HOSTS[environment] + "/v2/locations";

  let response: Response;

  try {
    response = await fetch(endpoint, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Square-Version": SQUARE_API_VERSION,
        Accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new SquareMerchantVerificationError(
      "Unable to contact Square location service.",
      "NETWORK_ERROR"
    );
  }

  let payload: unknown;

  try {
    payload = await response.json();
  } catch {
    throw new SquareMerchantVerificationError(
      "Square returned an invalid location response.",
      "INVALID_RESPONSE"
    );
  }

  if (!response.ok) {
    throw new SquareMerchantVerificationError(
      "Square could not retrieve business locations.",
      "PROVIDER_ERROR",
      response.status
    );
  }

  if (!isRecord(payload) || !Array.isArray(payload.locations)) {
    throw new SquareMerchantVerificationError(
      "Square returned incomplete location details.",
      "INVALID_RESPONSE"
    );
  }

  const locations: SquareLocation[] = [];

  for (const item of payload.locations) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      typeof item.name !== "string" ||
      !item.name.trim() ||
      typeof item.status !== "string" ||
      !item.status.trim()
    ) {
      throw new SquareMerchantVerificationError(
        "Square returned an invalid business location.",
        "INVALID_RESPONSE"
      );
    }

    let address: SquareLocation["address"];

    if (item.address !== undefined && item.address !== null) {
      if (!isRecord(item.address)) {
        throw new SquareMerchantVerificationError(
          "Square returned an invalid location address.",
          "INVALID_RESPONSE"
        );
      }

      const source = item.address;

      address = {
        ...(typeof source.address_line_1 === "string"
          ? { addressLine1: source.address_line_1 }
          : {}),
        ...(typeof source.locality === "string"
          ? { locality: source.locality }
          : {}),
        ...(typeof source.administrative_district_level_1 === "string"
          ? {
              administrativeDistrictLevel1:
                source.administrative_district_level_1,
            }
          : {}),
        ...(typeof source.postal_code === "string"
          ? { postalCode: source.postal_code }
          : {}),
        ...(typeof source.country === "string"
          ? { country: source.country }
          : {}),
      };
    }

    locations.push({
      id: item.id,
      name: item.name,
      status: item.status,
      ...(address ? { address } : {}),
    });
  }

  return { locations };
}
