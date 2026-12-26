import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../vector/vector-search", () => ({
  searchKnowledgeBase: vi.fn(async () => []),
}));

vi.mock("../vector/search-business-knowledge", () => ({
  searchBusinessKnowledge: vi.fn(async () => []),
}));

vi.mock("../ai/openai-client", () => ({
  generateKnowledgeAnswer: vi.fn(),
}));

import { runSupportAgent } from "./orchestrator";

const options = {
  businessId: "test-business",
  conversationId: "test-conversation",
  businessName: "Test Business",
  searchBusinessDocuments: vi.fn(async () => []),
  searchPolicies: vi.fn(async () => []),
};

describe("Support agent conversation handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("recognizes a normal greeting", async () => {
    const result = await runSupportAgent("Hello", options);

    expect(result.events).toContain("Intent detected: greeting");
    expect(result.answer).toContain("Welcome to Test Business");
    expect(result.toolsUsed).toBe(0);
  });

  it("recognizes a normal acknowledgement", async () => {
    const result = await runSupportAgent("Thanks", options);

    expect(result.events).toContain("Intent detected: acknowledgement");
    expect(result.answer).toContain("You're welcome");
    expect(result.toolsUsed).toBe(0);
  });

  it("does not disclose simulated refund history without trusted customer identity", async () => {
    const result = await runSupportAgent(
      "Can you check my refund status?",
      {
        ...options,
        conversationState: {
          pendingRefund: false,
          refundOutcomes: [
            {
              orderId: "ORD-5001",
              status: "approved",
              reason: "Refund approved",
              amount: 29,
              escalated: false,
              escalationCreated: false,
            },
          ],
        },
      }
    );

    expect(result.answer).toContain("can't securely access customer account");
    expect(result.answer).not.toContain("ORD-5001");
    expect(result.answer).not.toContain("approved");
    expect(result.events).toContain(
      "Customer identity is not verified by a trusted business integration"
    );
    expect(result.events).toContain(
      "Referring customer-specific request to human support"
    );
    expect(options.searchBusinessDocuments).not.toHaveBeenCalled();
  });
});


describe("Refund request safeguards", () => {
  const makeRefundOptions = (
    availabilityStatus: "enabled" | "disabled" | "missing" | "invalid",
    policyContent = "Refund requests may be reviewed by our support team."
  ) => {
    const getActiveRefundPolicy = vi.fn(async () => ({
      status: "found" as const,
      policy: {
          itemId: "test-policy-item",
          versionId: "test-policy-version",
          versionNumber: 1,
          title: "Business Refund Policy",
          content: policyContent,
        },
    }));

    const getRefundAvailability = vi.fn(async () => ({
      status: availabilityStatus,
    }));

    const escalateToHuman = vi.fn(async () => ({
      success: true as const,
      created: true,
      escalation: {
        id: "test-escalation-id",
        business_id: "test-business-id",
        conversation_id: "test-conversation-id",
        reason: "refund_dispute",
        details: "Test escalation",
        status: "pending" as const,
        created_at: "2026-01-01T00:00:00.000Z",
      },
    }));

    return {
      ...options,
      getRefundAvailability,
      getActiveRefundPolicy,
      escalateToHuman,
    };
  };

  it("explains when the business explicitly disables refunds", async () => {
    const refundOptions = makeRefundOptions("disabled");

    const result = await runSupportAgent(
      "I need a refund",
      refundOptions
    );

    expect(result.answer).toContain("does not offer refunds");
    expect(result.answer).toContain("No refund has been approved or issued");
    expect(result.escalated).toBe(true);
    expect(refundOptions.getActiveRefundPolicy).not.toHaveBeenCalled();
    expect(refundOptions.escalateToHuman).toHaveBeenCalledTimes(1);
  });

  it("uses insufficient-information wording when availability is missing", async () => {
    const refundOptions = makeRefundOptions("missing");

    const result = await runSupportAgent(
      "I need a refund",
      refundOptions
    );

    expect(result.answer).toContain(
      "doesn't have enough information to determine the refund options"
    );
    expect(result.escalated).toBe(true);
    expect(refundOptions.getActiveRefundPolicy).not.toHaveBeenCalled();
    expect(refundOptions.escalateToHuman).toHaveBeenCalledTimes(1);
  });

  it("escalates restrictive policy language for human review", async () => {
    const refundOptions = makeRefundOptions(
      "enabled",
      "All sales are final. No refunds."
    );

    const result = await runSupportAgent(
      "I need a refund",
      refundOptions
    );

    expect(result.answer).toContain("restrictive terms");
    expect(result.answer).toContain("No refund has been approved or issued");
    expect(result.escalated).toBe(true);
    expect(refundOptions.getActiveRefundPolicy).toHaveBeenCalledTimes(1);
    expect(refundOptions.escalateToHuman).toHaveBeenCalledTimes(1);
  });

  it("requires human identity verification even when policy permits review", async () => {
    const refundOptions = makeRefundOptions(
      "enabled",
      "Refund requests may be considered after review."
    );

    const result = await runSupportAgent(
      "I need a refund",
      refundOptions
    );

    expect(result.answer).toContain(
      "can't securely access customer or order records"
    );
    expect(result.answer).toContain("No refund has been approved or issued");
    expect(result.escalated).toBe(true);
    expect(refundOptions.getActiveRefundPolicy).toHaveBeenCalledTimes(1);
    expect(refundOptions.escalateToHuman).toHaveBeenCalledTimes(1);
  });

  it("fails safely when refund availability cannot be retrieved", async () => {
    const refundOptions = makeRefundOptions("enabled");
    refundOptions.getRefundAvailability.mockRejectedValueOnce(
      new Error("Settings lookup unavailable")
    );

    const result = await runSupportAgent(
      "I need a refund",
      refundOptions
    );

    expect(result.answer).toContain(
      "doesn't have enough information to determine the refund options"
    );
    expect(result.escalated).toBe(true);
    expect(refundOptions.getActiveRefundPolicy).not.toHaveBeenCalled();
    expect(refundOptions.escalateToHuman).toHaveBeenCalledTimes(1);
  });

  it("fails safely when the active refund policy cannot be retrieved", async () => {
    const refundOptions = makeRefundOptions("enabled");
    refundOptions.getActiveRefundPolicy.mockRejectedValueOnce(
      new Error("Policy lookup unavailable")
    );

    const result = await runSupportAgent(
      "I need a refund",
      refundOptions
    );

    expect(result.answer).toContain(
      "doesn't have enough information to determine the refund options"
    );
    expect(result.escalated).toBe(true);
    expect(refundOptions.escalateToHuman).toHaveBeenCalledTimes(1);
  });
});
