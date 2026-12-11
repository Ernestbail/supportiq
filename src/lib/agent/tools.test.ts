import { describe, expect, it } from "vitest";
import {
  verifyCustomer,
  getSubscription,
  processRefund,
  escalateToHuman,
} from "./tools";

describe("Customer verification", () => {
  it("verifies an active customer", async () => {
    const result = await verifyCustomer("CUS-1001");
    expect(result.success).toBe(true);
  });

  it("rejects a suspended customer", async () => {
    const result = await verifyCustomer("CUS-1002");
    expect(result.success).toBe(false);
  });

  it("rejects an unknown customer", async () => {
    const result = await verifyCustomer("CUS-9999");
    expect(result.success).toBe(false);
  });
});

describe("Subscription lookup", () => {
  it("returns the customer's subscription", async () => {
    const result = await getSubscription("CUS-1001");
    expect(result.success).toBe(true);
    expect(result.subscription?.plan).toBe("Pro");
  });

  it("handles a customer without a subscription", async () => {
    const result = await getSubscription("CUS-9999");
    expect(result.success).toBe(false);
  });
});

describe("Refund processing", () => {
  it("approves an eligible refund", async () => {
    const result = await processRefund("CUS-1001", "ORD-5001");
    expect(result.success).toBe(true);
    expect(result.refund?.status).toBe("simulated_approved");
    expect(result.refund?.amount).toBe(29);
  });

  it("denies a refund outside the 30-day window", async () => {
    const result = await processRefund("CUS-1001", "ORD-5003");
    expect(result.success).toBe(false);
    expect(result.message).toContain("30-day");
  });

  it("denies a refund for a suspended customer", async () => {
    const result = await processRefund("CUS-1002", "ORD-5002");
    expect(result.success).toBe(false);
    expect(result.message).toContain("verification");
  });

  it("rejects an order belonging to another customer", async () => {
    const result = await processRefund("CUS-1002", "ORD-5001");
    expect(result.success).toBe(false);
    expect(result.message).toContain("Order not found");
  });
});

describe("Human escalation", () => {
  it("creates a human review request", async () => {
    const result = await escalateToHuman(
      "CUS-1001",
      "refund_dispute",
      "Customer disputes the refund decision."
    );

    expect(result.success).toBe(true);
    expect(result.escalation?.status).toBe("pending_human_review");
  });

  it("rejects escalation without details", async () => {
    const result = await escalateToHuman(
      "CUS-1001",
      "refund_dispute",
      "   "
    );

    expect(result.success).toBe(false);
  });
});
