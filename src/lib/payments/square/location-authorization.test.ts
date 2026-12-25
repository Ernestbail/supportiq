import { beforeEach, describe, expect, it, vi } from "vitest";

const { authorizeBusinessAccess, maybeSingle } = vi.hoisted(() => ({
  authorizeBusinessAccess: vi.fn(),
  maybeSingle: vi.fn(),
}));

vi.mock("@/lib/payments/authorization", () => {
  class BusinessAuthorizationError extends Error {}
  return {
    authorizeBusinessAccess,
    BusinessAuthorizationError,
  };
});

import {
  assertSquarePaymentLocationAuthorized,
  SquareLocationAuthorizationError,
} from "./location-authorization";
import { BusinessAuthorizationError } from "@/lib/payments/authorization";

const businessId = "11111111-1111-4111-8111-111111111111";
const connectionId = "22222222-2222-4222-8222-222222222222";
const locationId = "square-location-123";

function setupDatabase(result: { data: unknown; error: unknown }) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle,
  };

  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  maybeSingle.mockResolvedValue(result);

  authorizeBusinessAccess.mockResolvedValue({
    businessId,
    userId: "user-123",
    role: "owner",
    supabase: { from: vi.fn().mockReturnValue(query) },
  });

  return query;
}

describe("assertSquarePaymentLocationAuthorized", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("allows an active location mapped to the authorized business and connection", async () => {
    const query = setupDatabase({
      data: { id: "mapping-1" },
      error: null,
    });

    await expect(
      assertSquarePaymentLocationAuthorized(
        businessId,
        connectionId,
        locationId
      )
    ).resolves.toBeUndefined();

    expect(query.eq).toHaveBeenCalledWith("business_id", businessId);
    expect(query.eq).toHaveBeenCalledWith("connection_id", connectionId);
    expect(query.eq).toHaveBeenCalledWith("provider", "square");
    expect(query.eq).toHaveBeenCalledWith("square_location_id", locationId);
    expect(query.eq).toHaveBeenCalledWith("is_active", true);
  });

  it("rejects a location without an active mapping", async () => {
    setupDatabase({ data: null, error: null });

    await expect(
      assertSquarePaymentLocationAuthorized(
        businessId,
        connectionId,
        locationId
      )
    ).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
  });

  it("rejects a database lookup failure", async () => {
    setupDatabase({
      data: null,
      error: { message: "database details" },
    });

    await expect(
      assertSquarePaymentLocationAuthorized(
        businessId,
        connectionId,
        locationId
      )
    ).rejects.toMatchObject({
      code: "DATABASE_ERROR",
    });
  });

  it("rejects unauthorized business access", async () => {
    authorizeBusinessAccess.mockRejectedValue(
      new BusinessAuthorizationError("forbidden", 403)
    );

    await expect(
      assertSquarePaymentLocationAuthorized(
        businessId,
        connectionId,
        locationId
      )
    ).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });

    expect(maybeSingle).not.toHaveBeenCalled();
  });

  it("rejects invalid input before authorization or database access", async () => {
    await expect(
      assertSquarePaymentLocationAuthorized(
        businessId,
        connectionId,
        " "
      )
    ).rejects.toBeInstanceOf(SquareLocationAuthorizationError);

    expect(authorizeBusinessAccess).not.toHaveBeenCalled();
  });

  it("does not hide unexpected authorization errors", async () => {
    authorizeBusinessAccess.mockRejectedValue(
      new Error("unexpected failure")
    );

    await expect(
      assertSquarePaymentLocationAuthorized(
        businessId,
        connectionId,
        locationId
      )
    ).rejects.toThrow("unexpected failure");
  });
});
