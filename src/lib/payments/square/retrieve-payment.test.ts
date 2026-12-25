import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeBusinessAccess: vi.fn(),
  getPaymentProviderCredential: vi.fn(),
  getSquareOAuthConfig: vi.fn(),
  verifySquareTokenStatus: vi.fn(),
  getSquarePayment: vi.fn(),
  assertSquarePaymentLocationAuthorized: vi.fn(),
}));

vi.mock("@/lib/payments/authorization", () => {
  class BusinessAuthorizationError extends Error {
    constructor(message: string, public status: 400 | 401 | 403 | 500) {
      super(message);
    }
  }
  return {
    authorizeBusinessAccess: mocks.authorizeBusinessAccess,
    BusinessAuthorizationError,
  };
});

vi.mock("@/lib/payments/credentials", () => ({
  getPaymentProviderCredential: mocks.getPaymentProviderCredential,
  PaymentCredentialError: class PaymentCredentialError extends Error {},
}));

vi.mock("./oauth", () => ({
  getSquareOAuthConfig: mocks.getSquareOAuthConfig,
}));

vi.mock("./token-status", () => ({
  verifySquareTokenStatus: mocks.verifySquareTokenStatus,
}));

vi.mock("./payments", () => ({
  getSquarePayment: mocks.getSquarePayment,
  SquarePaymentError: class SquarePaymentError extends Error {
    constructor(
      message: string,
      public code: string
    ) {
      super(message);
    }
  },
}));

vi.mock("./location-authorization", () => ({
  assertSquarePaymentLocationAuthorized:
    mocks.assertSquarePaymentLocationAuthorized,
  SquareLocationAuthorizationError: class SquareLocationAuthorizationError
    extends Error {
    constructor(
      message: string,
      public code: "NOT_AUTHORIZED" | "DATABASE_ERROR"
    ) {
      super(message);
    }
  },
}));

import {
  retrieveSquarePayment,
  SquarePaymentRetrievalError,
} from "./retrieve-payment";
import { BusinessAuthorizationError } from "@/lib/payments/authorization";

const businessId = "11111111-1111-4111-8111-111111111111";
const connectionId = "22222222-2222-4222-8222-222222222222";
const paymentId = "square-payment-123";

const connection = {
  id: connectionId,
  business_id: businessId,
  provider: "square",
  status: "connected",
  external_account_id: "merchant-12345678",
};

const squarePayment = {
  id: paymentId,
  locationId: "location-123",
  orderId: "order-123",
  customerId: "customer-123",
  status: "COMPLETED",
  amountMinor: 2500,
  refundedAmountMinor: 0,
  currency: "USD",
  createdAt: "2026-12-25T10:00:00Z",
  updatedAt: "2026-12-25T10:00:00Z",
};

function setupConnectionQuery(result: {
  data: unknown;
  error: unknown;
}) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue(result),
  };

  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);

  mocks.authorizeBusinessAccess.mockResolvedValue({
    businessId,
    userId: "user-123",
    role: "owner",
    supabase: {
      from: vi.fn().mockReturnValue(query),
    },
  });

  return query;
}

function setupSuccessfulRetrieval() {
  setupConnectionQuery({ data: connection, error: null });

  mocks.getPaymentProviderCredential.mockResolvedValue({
    businessId,
    connectionId,
    provider: "square",
    externalAccountId: connection.external_account_id,
    credential: JSON.stringify({
      provider: "square",
      environment: "sandbox",
      application_id: "square-app-123",
      merchant_id: connection.external_account_id,
      access_token: "secret-test-token",
      token_type: "bearer",
      expires_at: new Date(Date.now() + 3600000).toISOString(),
    }),
  });

  mocks.getSquareOAuthConfig.mockReturnValue({
    applicationId: "square-app-123",
  });

  mocks.verifySquareTokenStatus.mockResolvedValue({
    applicationId: "square-app-123",
    merchantId: connection.external_account_id,
    scopes: ["PAYMENTS_READ"],
    expiresAt: null,
  });

  mocks.getSquarePayment.mockResolvedValue(squarePayment);
  mocks.assertSquarePaymentLocationAuthorized.mockResolvedValue(undefined);
}

describe("retrieveSquarePayment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupSuccessfulRetrieval();
  });

  it("retrieves a payment after all authorization checks", async () => {
    const result = await retrieveSquarePayment({
      businessId,
      connectionId,
      externalPaymentId: paymentId,
    });

    expect(result).toEqual({
      provider: "square",
      externalPaymentId: paymentId,
      externalOrderId: "order-123",
      externalCustomerId: "customer-123",
      status: "paid",
      amountMinor: 2500,
      refundedAmountMinor: 0,
      currency: "USD",
      paidAt: null,
    });

    expect(mocks.verifySquareTokenStatus).toHaveBeenCalled();
    expect(mocks.getSquarePayment).toHaveBeenCalledWith(
      "secret-test-token",
      "sandbox",
      paymentId
    );
    expect(mocks.assertSquarePaymentLocationAuthorized).toHaveBeenCalledWith(
      businessId,
      connectionId,
      "location-123"
    );
  });

  it("rejects invalid identifiers before authorization", async () => {
    await expect(
      retrieveSquarePayment({
        businessId: "invalid",
        connectionId,
        externalPaymentId: paymentId,
      })
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    expect(mocks.authorizeBusinessAccess).not.toHaveBeenCalled();
  });

  it("rejects unauthorized business access", async () => {
    mocks.authorizeBusinessAccess.mockRejectedValue(
      new BusinessAuthorizationError("forbidden", 403)
    );

    await expect(
      retrieveSquarePayment({
        businessId,
        connectionId,
        externalPaymentId: paymentId,
      })
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });

    expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
  });

  it("rejects a connection that is not connected", async () => {
    setupConnectionQuery({
      data: { ...connection, status: "disconnected" },
      error: null,
    });

    await expect(
      retrieveSquarePayment({
        businessId,
        connectionId,
        externalPaymentId: paymentId,
      })
    ).rejects.toMatchObject({ code: "CONNECTION_UNAVAILABLE" });

    expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
  });

  it("rejects a connection lookup database failure", async () => {
    setupConnectionQuery({
      data: null,
      error: { message: "private database details" },
    });

    await expect(
      retrieveSquarePayment({
        businessId,
        connectionId,
        externalPaymentId: paymentId,
      })
    ).rejects.toMatchObject({ code: "DATABASE_ERROR" });

    expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
  });

  it("rejects a payment from an unauthorized location", async () => {
    const { SquareLocationAuthorizationError } = await import(
      "./location-authorization"
    );

    mocks.assertSquarePaymentLocationAuthorized.mockRejectedValue(
      new SquareLocationAuthorizationError(
        "not authorized",
        "NOT_AUTHORIZED"
      )
    );

    await expect(
      retrieveSquarePayment({
        businessId,
        connectionId,
        externalPaymentId: paymentId,
      })
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
  });

  it("does not return payment data when location verification fails", async () => {
    const { SquareLocationAuthorizationError } = await import(
      "./location-authorization"
    );

    mocks.assertSquarePaymentLocationAuthorized.mockRejectedValue(
      new SquareLocationAuthorizationError(
        "database unavailable",
        "DATABASE_ERROR"
      )
    );

    await expect(
      retrieveSquarePayment({
        businessId,
        connectionId,
        externalPaymentId: paymentId,
      })
    ).rejects.toBeInstanceOf(SquarePaymentRetrievalError);
  });

  it("rejects expired stored credentials before contacting Square", async () => {
    mocks.getPaymentProviderCredential.mockResolvedValue({
      businessId,
      connectionId,
      provider: "square",
      externalAccountId: connection.external_account_id,
      credential: JSON.stringify({
        provider: "square",
        environment: "sandbox",
        application_id: "square-app-123",
        merchant_id: connection.external_account_id,
        access_token: "secret-test-token",
        token_type: "bearer",
        expires_at: "2020-01-01T00:00:00Z",
      }),
    });

    await expect(
      retrieveSquarePayment({
        businessId,
        connectionId,
        externalPaymentId: paymentId,
      })
    ).rejects.toMatchObject({ code: "CREDENTIAL_ERROR" });

    expect(mocks.getSquarePayment).not.toHaveBeenCalled();
  });
});
