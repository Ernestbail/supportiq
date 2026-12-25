
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  createAdminClient: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

import {
  getPaymentProviderCredential,
  PaymentCredentialError,
} from "./credentials";

const BUSINESS_ID = "11111111-1111-4111-8111-111111111111";
const CONNECTION_ID = "22222222-2222-4222-8222-222222222222";

describe("payment credential service", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.createAdminClient.mockReturnValue({
      rpc: mocks.rpc,
    });
  });

  it("rejects invalid IDs without accessing Supabase", async () => {
    await expect(
      getPaymentProviderCredential("invalid", CONNECTION_ID, "square")
    ).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });

    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });

  it("rejects invalid provider identifiers", async () => {
    await expect(
      getPaymentProviderCredential(BUSINESS_ID, CONNECTION_ID, " ")
    ).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });

    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });

  it("retrieves credentials for the requested provider and connection", async () => {
    mocks.rpc.mockResolvedValue({
      data: [
        {
          provider: "square",
          external_account_id: "square-account-123",
          credential: "sandbox-secret",
        },
      ],
      error: null,
    });

    const result = await getPaymentProviderCredential(
      BUSINESS_ID,
      CONNECTION_ID,
      "SQUARE"
    );

    expect(mocks.rpc).toHaveBeenCalledWith(
      "get_business_payment_credential",
      {
        p_business_id: BUSINESS_ID,
        p_connection_id: CONNECTION_ID,
      }
    );

    expect(result).toEqual({
      businessId: BUSINESS_ID,
      connectionId: CONNECTION_ID,
      provider: "square",
      externalAccountId: "square-account-123",
      credential: "sandbox-secret",
    });
  });

  it("rejects credentials belonging to a different provider", async () => {
    mocks.rpc.mockResolvedValue({
      data: [
        {
          provider: "stripe",
          external_account_id: "stripe-account-123",
          credential: "sensitive-secret",
        },
      ],
      error: null,
    });

    await expect(
      getPaymentProviderCredential(
        BUSINESS_ID,
        CONNECTION_ID,
        "square"
      )
    ).rejects.toMatchObject({
      code: "PROVIDER_MISMATCH",
      message:
        "The payment connection does not match the expected provider.",
    });
  });

  it("does not expose credentials in database errors", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: {
        message: "Sensitive database details",
      },
    });

    await expect(
      getPaymentProviderCredential(
        BUSINESS_ID,
        CONNECTION_ID,
        "square"
      )
    ).rejects.toMatchObject({
      name: "PaymentCredentialError",
      code: "DATABASE_ERROR",
      message: "Unable to retrieve payment credentials.",
    });
  });

  it("rejects connections without available credentials", async () => {
    mocks.rpc.mockResolvedValue({
      data: [],
      error: null,
    });

    await expect(
      getPaymentProviderCredential(
        BUSINESS_ID,
        CONNECTION_ID,
        "square"
      )
    ).rejects.toMatchObject({
      code: "NOT_AVAILABLE",
    });
  });

  it("rejects incomplete credential records", async () => {
    mocks.rpc.mockResolvedValue({
      data: [
        {
          provider: "square",
          external_account_id: "square-account-123",
          credential: "",
        },
      ],
      error: null,
    });

    await expect(
      getPaymentProviderCredential(
        BUSINESS_ID,
        CONNECTION_ID,
        "square"
      )
    ).rejects.toBeInstanceOf(PaymentCredentialError);
  });

  it("rejects responses without data", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: null,
    });

    await expect(
      getPaymentProviderCredential(
        BUSINESS_ID,
        CONNECTION_ID,
        "square"
      )
    ).rejects.toMatchObject({
      code: "NOT_AVAILABLE",
    });
  });
});
