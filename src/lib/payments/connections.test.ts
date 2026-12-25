import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeBusinessAccess: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  order: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("./authorization", () => ({
  authorizeBusinessAccess: mocks.authorizeBusinessAccess,
  BusinessAuthorizationError: class BusinessAuthorizationError extends Error {
    status: number;

    constructor(message: string, status: number) {
      super(message);
      this.name = "BusinessAuthorizationError";
      this.status = status;
    }
  },
}));

import {
  listBusinessPaymentConnections,
  PaymentConnectionAccessError,
} from "./connections";

import { BusinessAuthorizationError } from "./authorization";

const businessId = "11111111-1111-4111-8111-111111111111";

const connection = {
  id: "33333333-3333-4333-8333-333333333333",
  business_id: businessId,
  provider: "square",
  status: "connected",
  external_account_id: "square-account-123",
  connected_at: "2026-12-24T10:00:00.000Z",
  disconnected_at: null,
};

const supabase = {
  from: mocks.from,
};

function setup() {
  mocks.authorizeBusinessAccess.mockResolvedValue({
    businessId,
    userId: "22222222-2222-4222-8222-222222222222",
    role: "owner",
    supabase,
  });

  mocks.from.mockReturnValue({
    select: mocks.select,
  });

  mocks.select.mockReturnValue({
    eq: mocks.eq,
  });

  mocks.eq.mockReturnValue({
    order: mocks.order,
  });

  mocks.order.mockResolvedValue({
    data: [connection],
    error: null,
  });
}

describe("listBusinessPaymentConnections", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setup();
  });

  it.each(["owner", "admin"])(
    "allows authorized %s members to retrieve connections",
    async (role) => {
      mocks.authorizeBusinessAccess.mockResolvedValue({
        businessId,
        userId: "22222222-2222-4222-8222-222222222222",
        role,
        supabase,
      });

      await expect(
        listBusinessPaymentConnections(businessId)
      ).resolves.toEqual([
        {
          id: connection.id,
          businessId,
          provider: "square",
          status: "connected",
          externalAccountId: "square-account-123",
          connectedAt: "2026-12-24T10:00:00.000Z",
          disconnectedAt: null,
        },
      ]);

      expect(mocks.authorizeBusinessAccess).toHaveBeenCalledWith(businessId);
      expect(mocks.from).toHaveBeenCalledWith(
        "business_payment_connections"
      );
    }
  );

  it("rejects invalid business IDs", async () => {
    mocks.authorizeBusinessAccess.mockRejectedValue(
      new BusinessAuthorizationError(
        "A valid business ID is required.",
        400
      )
    );

    await expect(
      listBusinessPaymentConnections("invalid-id")
    ).rejects.toMatchObject({
      name: "PaymentConnectionAccessError",
      status: 403,
      message: "A valid business ID is required.",
    });

    expect(mocks.authorizeBusinessAccess).toHaveBeenCalledWith("invalid-id");
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated users", async () => {
    mocks.authorizeBusinessAccess.mockRejectedValue(
      new BusinessAuthorizationError("Authentication is required.", 401)
    );

    await expect(
      listBusinessPaymentConnections(businessId)
    ).rejects.toMatchObject({
      status: 401,
      message: "You must be signed in to view payment connections.",
    });

    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("rejects agents and users without business access", async () => {
    mocks.authorizeBusinessAccess.mockRejectedValue(
      new BusinessAuthorizationError(
        "Business access is not authorized.",
        403
      )
    );

    await expect(
      listBusinessPaymentConnections(businessId)
    ).rejects.toMatchObject({
      status: 403,
      message: "Only business owners and admins can view payment connections.",
    });

    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("does not retrieve connections when membership verification fails", async () => {
    mocks.authorizeBusinessAccess.mockRejectedValue(
      new BusinessAuthorizationError(
        "Unable to verify business permissions.",
        500
      )
    );

    await expect(
      listBusinessPaymentConnections(businessId)
    ).rejects.toMatchObject({
      status: 500,
      message: "Unable to verify business permissions.",
    });

    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("scopes the query to the authorized business and sorts newest first", async () => {
    await listBusinessPaymentConnections(businessId);

    expect(mocks.from).toHaveBeenCalledWith(
      "business_payment_connections"
    );

    expect(mocks.select).toHaveBeenCalledWith(
      "id, business_id, provider, status, external_account_id, connected_at, disconnected_at"
    );

    expect(mocks.eq).toHaveBeenCalledWith("business_id", businessId);

    expect(mocks.order).toHaveBeenCalledWith("created_at", {
      ascending: false,
    });
  });

  it("returns an empty array when no connections exist", async () => {
    mocks.order.mockResolvedValue({
      data: null,
      error: null,
    });

    await expect(
      listBusinessPaymentConnections(businessId)
    ).resolves.toEqual([]);
  });

  it("returns a safe error when connection retrieval fails", async () => {
    mocks.order.mockResolvedValue({
      data: null,
      error: { message: "Sensitive database details" },
    });

    await expect(
      listBusinessPaymentConnections(businessId)
    ).rejects.toMatchObject({
      name: "PaymentConnectionAccessError",
      status: 500,
      message: "Unable to retrieve payment connections.",
    });
  });

  it("preserves unexpected errors instead of exposing or disguising them", async () => {
    mocks.authorizeBusinessAccess.mockRejectedValue(
      new Error("Unexpected internal failure")
    );

    await expect(
      listBusinessPaymentConnections(businessId)
    ).rejects.toThrow("Unexpected internal failure");

    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("uses the authorized business ID rather than trusting a separate query value", async () => {
    const authorizedBusinessId =
      "44444444-4444-4444-8444-444444444444";

    mocks.authorizeBusinessAccess.mockResolvedValue({
      businessId: authorizedBusinessId,
      userId: "22222222-2222-4222-8222-222222222222",
      role: "owner",
      supabase,
    });

    mocks.order.mockResolvedValue({
      data: [],
      error: null,
    });

    await listBusinessPaymentConnections(businessId);

    expect(mocks.eq).toHaveBeenCalledWith(
      "business_id",
      authorizedBusinessId
    );
  });
});
