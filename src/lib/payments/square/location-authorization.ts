import "server-only";

import {
  authorizeBusinessAccess,
  BusinessAuthorizationError,
} from "@/lib/payments/authorization";

export class SquareLocationAuthorizationError extends Error {
  constructor(
    message: string,
    public readonly code: "NOT_AUTHORIZED" | "DATABASE_ERROR"
  ) {
    super(message);
    this.name = "SquareLocationAuthorizationError";
  }
}

export async function assertSquarePaymentLocationAuthorized(
  businessId: string,
  connectionId: string,
  locationId: string
): Promise<void> {
  if (
    !businessId.trim() ||
    !connectionId.trim() ||
    !locationId.trim() ||
    locationId.length > 255
  ) {
    throw new SquareLocationAuthorizationError(
      "Payment location is not authorized.",
      "NOT_AUTHORIZED"
    );
  }

  let access: Awaited<ReturnType<typeof authorizeBusinessAccess>>;

  try {
    access = await authorizeBusinessAccess(businessId);
  } catch (error) {
    if (error instanceof BusinessAuthorizationError) {
      throw new SquareLocationAuthorizationError(
        "Business access is not authorized.",
        "NOT_AUTHORIZED"
      );
    }
    throw error;
  }

  const { data, error } = await access.supabase
    .from("business_square_locations")
    .select("id")
    .eq("business_id", access.businessId)
    .eq("connection_id", connectionId)
    .eq("provider", "square")
    .eq("square_location_id", locationId)
    .eq("is_active", true)
    .maybeSingle();

  if (error) {
    throw new SquareLocationAuthorizationError(
      "Unable to verify the authorized Square location.",
      "DATABASE_ERROR"
    );
  }

  if (!data) {
    throw new SquareLocationAuthorizationError(
      "Payment location is not authorized.",
      "NOT_AUTHORIZED"
    );
  }
}
