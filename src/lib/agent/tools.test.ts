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
  it("validates an eligible refund without automatically approving it", async () => {
    const result = await processRefund("CUS-1001", "ORD-5001");

    expect(result.success).toBe(true);
    expect(result.refund?.status).toBe("validated");
    expect(result.refund?.amount).toBe(29);
    expect(result.refund?.daysSincePurchase).toBe(5);
  });

  it("denies validation for a suspended customer", async () => {
    const result = await processRefund("CUS-1002", "ORD-5002");

    expect(result.success).toBe(false);
    expect(result.message).toContain("verification");
  });

  it("validates a paid order without applying a universal time limit", async () => {
    const result = await processRefund("CUS-1001", "ORD-5003");

    expect(result.success).toBe(true);
    expect(result.refund?.status).toBe("validated");
    expect(result.refund?.amount).toBe(29);
    expect(result.refund?.daysSincePurchase).toBe(40);
  });

  it("rejects an order belonging to another customer", async () => {
    const result = await processRefund("CUS-1002", "ORD-5001");

    expect(result.success).toBe(false);
    expect(result.message).toContain("Order not found");
  });
});

describe("Human escalation", () => {
  it("rejects invalid business and conversation IDs", async () => {
    const result = await escalateToHuman(
      "not-a-business-id",
      "not-a-conversation-id",
      "refund_dispute",
      "Customer disputes the refund decision."
    );

    expect(result.success).toBe(false);
  });

  it("rejects escalation without details", async () => {
    const result = await escalateToHuman(
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
      "refund_dispute",
      "   "
    );

    expect(result.success).toBe(false);
  });
});
