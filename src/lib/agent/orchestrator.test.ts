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
