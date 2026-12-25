
import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface PaymentProviderCredential {
  businessId: string;
  connectionId: string;
  provider: string;
  externalAccountId: string;
  credential: string;
}

export class PaymentCredentialError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "INVALID_INPUT"
      | "NOT_AVAILABLE"
      | "DATABASE_ERROR"
      | "PROVIDER_MISMATCH"
  ) {
    super(message);
    this.name = "PaymentCredentialError";
  }
}

/**
 * Retrieves credentials for one connected payment account.
 *
 * Server-only. Call only after the business operation has
 * been authorized. Never log or expose the returned credential.
 */
export async function getPaymentProviderCredential(
  businessId: string,
  connectionId: string,
  expectedProvider: string
): Promise<PaymentProviderCredential> {
  if (
    !UUID_PATTERN.test(businessId) ||
    !UUID_PATTERN.test(connectionId) ||
    typeof expectedProvider !== "string" ||
    !/^[a-z][a-z0-9_-]{1,49}$/i.test(expectedProvider.trim())
  ) {
    throw new PaymentCredentialError(
      "Valid business, connection, and provider identifiers are required.",
      "INVALID_INPUT"
    );
  }

  const normalizedProvider = expectedProvider.trim().toLowerCase();
  const supabase = createAdminClient();

  const { data, error } = await supabase.rpc(
    "get_business_payment_credential",
    {
      p_business_id: businessId,
      p_connection_id: connectionId,
    }
  );

  if (error) {
    throw new PaymentCredentialError(
      "Unable to retrieve payment credentials.",
      "DATABASE_ERROR"
    );
  }

  const result = data?.[0];

  if (
    !result ||
    typeof result.provider !== "string" ||
    typeof result.external_account_id !== "string" ||
    typeof result.credential !== "string" ||
    !result.credential
  ) {
    throw new PaymentCredentialError(
      "Credentials are unavailable for this payment connection.",
      "NOT_AVAILABLE"
    );
  }

  if (result.provider.trim().toLowerCase() !== normalizedProvider) {
    throw new PaymentCredentialError(
      "The payment connection does not match the expected provider.",
      "PROVIDER_MISMATCH"
    );
  }

  return {
    businessId,
    connectionId,
    provider: normalizedProvider,
    externalAccountId: result.external_account_id,
    credential: result.credential,
  };
}
