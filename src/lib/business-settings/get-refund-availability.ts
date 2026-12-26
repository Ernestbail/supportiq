import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RefundAvailabilityResult =
  | { status: "enabled" }
  | { status: "disabled" }
  | { status: "missing" | "invalid" };

export async function getRefundAvailability(
  businessId: string
): Promise<RefundAvailabilityResult> {
  if (!UUID_REGEX.test(businessId)) {
    return { status: "invalid" };
  }

  const supabase = createAdminClient();

  const { data, error } = await supabase
    .from("business_settings")
    .select("refunds_enabled")
    .eq("business_id", businessId)
    .maybeSingle();

  if (error) {
    throw new Error(
      `Could not retrieve business refund availability: ${error.message}`
    );
  }

  if (!data || typeof data.refunds_enabled !== "boolean") {
    return { status: "missing" };
  }

  return data.refunds_enabled
    ? { status: "enabled" }
    : { status: "disabled" };
}
