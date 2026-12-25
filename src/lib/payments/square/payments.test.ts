import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getSquarePayment,
  SquarePaymentError,
} from "./payments";

const payment = {
  id: "payment-123",
  location_id: "location-456",
  order_id: "order-789",
  customer_id: "customer-123",
  status: "COMPLETED",
  amount_money: { amount: 2500, currency: "USD" },
  refunded_money: { amount: 500, currency: "USD" },
  created_at: "2026-12-25T10:00:00Z",
  updated_at: "2026-12-25T10:05:00Z",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("getSquarePayment", () => {
  it("retrieves and sanitizes a sandbox payment", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ payment }), { status: 200 })
    );

    const result = await getSquarePayment(
      "test-token",
      "sandbox",
      "payment-123"
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "https://connect.squareupsandbox.com/v2/payments/payment-123",
      expect.objectContaining({
        method: "GET",
        cache: "no-store",
        headers: expect.objectContaining({
          Authorization: "Bearer test-token",
          "Square-Version": "2026-12-16",
        }),
      })
    );

    expect(result).toEqual({
      id: "payment-123",
      locationId: "location-456",
      orderId: "order-789",
      customerId: "customer-123",
      status: "COMPLETED",
      amountMinor: 2500,
      refundedAmountMinor: 500,
      currency: "USD",
      createdAt: payment.created_at,
      updatedAt: payment.updated_at,
    });
  });

  it("uses the production Square endpoint", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ payment }), { status: 200 })
    );

    await getSquarePayment("test-token", "production", "payment-123");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://connect.squareup.com/v2/payments/payment-123",
      expect.any(Object)
    );
  });

  it("defaults missing refunded money to zero", async () => {
    const { refunded_money: _refunded, ...paymentWithoutRefund } = payment;

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ payment: paymentWithoutRefund }),
        { status: 200 }
      )
    );

    const result = await getSquarePayment(
      "test-token",
      "sandbox",
      "payment-123"
    );

    expect(result.refundedAmountMinor).toBe(0);
  });

  it("rejects invalid input before making a request", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");

    await expect(
      getSquarePayment("", "sandbox", "payment-123")
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    await expect(
      getSquarePayment("test-token", "sandbox", " ")
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a payment ID mismatch", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ payment: { ...payment, id: "different-id" } }),
        { status: 200 }
      )
    );

    await expect(
      getSquarePayment("test-token", "sandbox", "payment-123")
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("rejects invalid money values", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          payment: {
            ...payment,
            amount_money: { amount: -1, currency: "USD" },
          },
        }),
        { status: 200 }
      )
    );

    await expect(
      getSquarePayment("test-token", "sandbox", "payment-123")
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("rejects inconsistent currencies", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          payment: {
            ...payment,
            refunded_money: { amount: 500, currency: "EUR" },
          },
        }),
        { status: 200 }
      )
    );

    await expect(
      getSquarePayment("test-token", "sandbox", "payment-123")
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("returns a safe not-found error for 404", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("not found", { status: 404 })
    );

    await expect(
      getSquarePayment("test-token", "sandbox", "payment-123")
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "The requested Square payment was not found.",
    });
  });

  it("hides provider error details", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("sensitive provider details", { status: 500 })
    );

    await expect(
      getSquarePayment("test-token", "sandbox", "payment-123")
    ).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      message: "Square could not retrieve the payment.",
    });
  });

  it("hides network error details", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("sensitive network details")
    );

    await expect(
      getSquarePayment("test-token", "sandbox", "payment-123")
    ).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      message: "Square payment retrieval is temporarily unavailable.",
    });
  });

  it("rejects malformed Square responses", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("{invalid json", { status: 200 })
    );

    await expect(
      getSquarePayment("test-token", "sandbox", "payment-123")
    ).rejects.toBeInstanceOf(SquarePaymentError);
  });
});
