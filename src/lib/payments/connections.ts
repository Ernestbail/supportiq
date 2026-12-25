import "server-only";

import {
  authorizeBusinessAccess,
  BusinessAuthorizationError,
} from "./authorization";

import type { PaymentConnection } from "./types";

export class PaymentConnectionAccessError extends Error {
  constructor(
    message: string,
    public readonly status: 401 | 403 | 500
  ) {
    super(message);
    this.name = "PaymentConnectionAccessError";
  }
}

export async function listBusinessPaymentConnections(
  businessId: string
): Promise<PaymentConnection[]> {
  let access;

  try {
    access = await authorizeBusinessAccess(businessId);
  } catch (error) {
    if (error instanceof BusinessAuthorizationError) {
      if (error.status === 400) {
        throw new PaymentConnectionAccessError(
          "A valid business ID is required.",
          403
        );
      }

      if (error.status === 401) {
        throw new PaymentConnectionAccessError(
          "You must be signed in to view payment connections.",
          401
        );
      }

      if (error.status === 403) {
        throw new PaymentConnectionAccessError(
          "Only business owners and admins can view payment connections.",
          403
        );
      }

      throw new PaymentConnectionAccessError(
        "Unable to verify business permissions.",
        500
      );
    }

    throw error;
  }

  const { data, error } = await access.supabase
    .from("business_payment_connections")
    .select(
      "id, business_id, provider, status, external_account_id, connected_at, disconnected_at"
    )
    .eq("business_id", access.businessId)
    .order("created_at", { ascending: false });

  if (error) {
    throw new PaymentConnectionAccessError(
      "Unable to retrieve payment connections.",
      500
    );
  }

  return (data ?? []).map((connection) => ({
    id: connection.id,
    businessId: connection.business_id,
    provider: connection.provider,
    status: connection.status as PaymentConnection["status"],
    externalAccountId: connection.external_account_id,
    connectedAt: connection.connected_at,
    disconnectedAt: connection.disconnected_at,
  }));
}
