import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const VALID_REASONS = [
  "identity_verification",
  "refund_dispute",
  "billing_issue",
  "low_confidence",
  "customer_request",
  "technical_issue",
] as const;

export type EscalationReason = (typeof VALID_REASONS)[number];

export type EscalationRecord = {
  id: string;
  business_id: string;
  conversation_id: string;
  reason: string;
  details: string;
  status: "pending" | "assigned";
  created_at: string;
};

export type CreateEscalationResult =
  | {
      success: true;
      created: boolean;
      escalation: EscalationRecord;
    }
  | {
      success: false;
      message: string;
      escalation: null;
    };

type CreateEscalationRpcResult = EscalationRecord & {
  created: boolean;
};

export async function createEscalation(input: {
  businessId: string;
  conversationId: string;
  reason: EscalationReason;
  details: string;
}): Promise<CreateEscalationResult> {
  const { businessId, conversationId, reason } = input;
  const details = input.details.trim();

  if (!UUID_REGEX.test(businessId) || !UUID_REGEX.test(conversationId)) {
    return {
      success: false,
      message: "A valid business and conversation ID are required.",
      escalation: null,
    };
  }

  if (!VALID_REASONS.includes(reason)) {
    return {
      success: false,
      message: "A valid escalation reason is required.",
      escalation: null,
    };
  }

  if (!details || details.length > 10000) {
    return {
      success: false,
      message:
        "Escalation details must contain between 1 and 10000 characters.",
      escalation: null,
    };
  }

  try {
    const supabase = createAdminClient();

    const { data, error } = await supabase.rpc("create_support_escalation", {
      p_business_id: businessId,
      p_conversation_id: conversationId,
      p_reason: reason,
      p_details: details,
    });

    if (error || !data) {
      return {
        success: false,
        message: "The escalation could not be created. Please try again.",
        escalation: null,
      };
    }

    const row = (
      Array.isArray(data) ? data[0] : data
    ) as CreateEscalationRpcResult | undefined;

    if (
      !row ||
      !row.id ||
      row.business_id !== businessId ||
      row.conversation_id !== conversationId ||
      typeof row.created !== "boolean"
    ) {
      return {
        success: false,
        message: "The escalation service returned an invalid response.",
        escalation: null,
      };
    }

    return {
      success: true,
      created: row.created,
      escalation: {
        id: row.id,
        business_id: row.business_id,
        conversation_id: row.conversation_id,
        reason: row.reason,
        details: row.details,
        status: row.status,
        created_at: row.created_at,
      },
    };
  } catch {
    return {
      success: false,
      message: "The escalation service is temporarily unavailable.",
      escalation: null,
    };
  }
}
