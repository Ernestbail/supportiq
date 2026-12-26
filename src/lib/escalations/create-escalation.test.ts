import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(),
}));

import { createAdminClient } from "@/lib/supabase/admin";
import { createEscalation } from "./create-escalation";

const businessId = "11111111-1111-4111-8111-111111111111";
const conversationId = "22222222-2222-4222-8222-222222222222";

const escalation = {
  id: "33333333-3333-4333-8333-333333333333",
  business_id: businessId,
  conversation_id: conversationId,
  reason: "refund_dispute",
  details: "Customer disputes the refund decision.",
  status: "pending",
  created_at: "2026-12-21T12:00:00.000Z",
};

function makeSupabase(rpcResult: unknown) {
  const rpc = vi.fn().mockResolvedValue(rpcResult);

  return {
    client: { rpc },
    rpc,
  };
}

describe("createEscalation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("persists a new escalation", async () => {
    const mock = makeSupabase({
      data: [{ ...escalation, created: true }],
      error: null,
    });

    vi.mocked(createAdminClient).mockReturnValue(mock.client as never);

    const result = await createEscalation({
      businessId,
      conversationId,
      reason: "refund_dispute",
      details: " Customer disputes the refund decision. ",
    });

    expect(result.success).toBe(true);

    if (result.success) {
      expect(result.created).toBe(true);
      expect(result.escalation.id).toBe(escalation.id);
      expect(result.escalation.details).toBe(escalation.details);
    }

    expect(mock.rpc).toHaveBeenCalledWith("create_support_escalation", {
      p_business_id: businessId,
      p_conversation_id: conversationId,
      p_reason: "refund_dispute",
      p_details: escalation.details,
    });
  });

  it("returns the existing active escalation after a duplicate request", async () => {
    const mock = makeSupabase({
      data: [{ ...escalation, created: false }],
      error: null,
    });

    vi.mocked(createAdminClient).mockReturnValue(mock.client as never);

    const result = await createEscalation({
      businessId,
      conversationId,
      reason: "refund_dispute",
      details: "Customer disputes the refund decision.",
    });

    expect(result.success).toBe(true);

    if (result.success) {
      expect(result.created).toBe(false);
      expect(result.escalation.id).toBe(escalation.id);
    }

    expect(mock.rpc).toHaveBeenCalledTimes(1);
  });

  it("returns a safe failure when the database throws", async () => {
    vi.mocked(createAdminClient).mockImplementation(() => {
      throw new Error("Private database configuration detail");
    });

    const result = await createEscalation({
      businessId,
      conversationId,
      reason: "refund_dispute",
      details: "Customer disputes the refund decision.",
    });

    expect(result.success).toBe(false);

    if (!result.success) {
      expect(result.message).toBe(
        "The escalation service is temporarily unavailable."
      );
      expect(result.message).not.toContain("Private database");
    }
  });
});
