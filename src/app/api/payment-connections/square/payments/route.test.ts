import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { retrieveSquarePayment } = vi.hoisted(() => ({
  retrieveSquarePayment: vi.fn(),
}));

vi.mock("@/lib/payments/square/retrieve-payment", () => ({
  retrieveSquarePayment,
  SquarePaymentRetrievalError: class SquarePaymentRetrievalError extends Error {
    constructor(
      message: string,
      public code: string
    ) {
      super(message);
    }
  },
}));

import { GET } from "./route";
import { SquarePaymentRetrievalError } from "@/lib/payments/square/retrieve-payment";

const payment = {
  provider: "square",
  externalPaymentId: "payment-123",
  externalOrderId: "order-123",
  externalCustomerId: "customer-123",
  status: "paid",
  amountMinor: 2500,
  refundedAmountMinor: 0,
  currency: "USD",
  paidAt: null,
};

function request(query = "") {
  return new NextRequest(
    `http://localhost/api/payment-connections/square/payments${query}`
  );
}

describe("Square payment retrieval API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    retrieveSquarePayment.mockResolvedValue(payment);
  });

  it("returns a sanitized payment with private no-cache headers", async () => {
    const response = await GET(
      request("?businessId=business-1&connectionId=connection-1&paymentId=payment-123")
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ payment });
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(response.headers.get("Pragma")).toBe("no-cache");
    expect(response.headers.get("Vary")).toBe("Cookie");
  });

  it("passes only business, connection, and payment IDs to the service", async () => {
    await GET(
      request("?businessId=business-1&connectionId=connection-1&paymentId=payment-123")
    );

    expect(retrieveSquarePayment).toHaveBeenCalledWith({
      businessId: "business-1",
      connectionId: "connection-1",
      externalPaymentId: "payment-123",
    });
  });

  it.each([
    ["INVALID_INPUT", 400],
    ["NOT_AUTHORIZED", 403],
    ["PAYMENT_NOT_FOUND", 404],
    ["CONNECTION_UNAVAILABLE", 409],
    ["CREDENTIAL_ERROR", 409],
    ["TOKEN_INVALID", 409],
    ["DATABASE_ERROR", 503],
    ["PROVIDER_ERROR", 502],
    ["INVALID_RESPONSE", 502],
  ])("maps %s to HTTP %i without exposing internal details", async (code, status) => {
    retrieveSquarePayment.mockRejectedValue(
      new SquarePaymentRetrievalError("private internal details", code as ConstructorParameters<typeof SquarePaymentRetrievalError>[1])
    );

    const response = await GET(request(
      "?businessId=business-1&connectionId=connection-1&paymentId=payment-123"
    ));

    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain("private internal details");
    expect(response.headers.get("Cache-Control")).toContain("no-store");
  });

  it("returns a safe generic error for unexpected failures", async () => {
    retrieveSquarePayment.mockRejectedValue(
      new Error("private unexpected details")
    );

    const response = await GET(request());

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "An unexpected error occurred.",
    });
    expect(response.headers.get("Cache-Control")).toContain("no-store");
  });
});
