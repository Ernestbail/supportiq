import { afterEach, describe, expect, it, vi } from "vitest";
import {
  verifySquareMerchant,
  listSquareLocations,
  SquareMerchantVerificationError,
} from "./merchant";

describe("verifySquareMerchant", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const mockFetch = (response: unknown, status = 200) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(response), { status })
      )
    );
  };

  it("verifies a matching Sandbox merchant", async () => {
    mockFetch({ merchant: { id: "MERCHANT12345678" } });

    await expect(
      verifySquareMerchant(
        "sandbox-access-token",
        "MERCHANT12345678",
        "sandbox"
      )
    ).resolves.toEqual({ merchantId: "MERCHANT12345678" });
  });

  it("uses the Production endpoint when configured", async () => {
    mockFetch({ merchant: { id: "MERCHANT12345678" } });

    await verifySquareMerchant(
      "production-access-token",
      "MERCHANT12345678",
      "production"
    );

    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("connect.squareup.com"),
      expect.any(Object)
    );
  });

  it("sends the access token and API version in headers", async () => {
    mockFetch({ merchant: { id: "MERCHANT12345678" } });

    await verifySquareMerchant(
      "sandbox-access-token",
      "MERCHANT12345678",
      "sandbox"
    );

    expect(fetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer sandbox-access-token",
          "Square-Version": "2026-12-16",
        }),
        cache: "no-store",
      })
    );
  });

  it("rejects invalid input", async () => {
    await expect(
      verifySquareMerchant("", "MERCHANT12345678", "sandbox")
    ).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });

  it("rejects a merchant identity mismatch", async () => {
    mockFetch({ merchant: { id: "DIFFERENT12345678" } });

    await expect(
      verifySquareMerchant(
        "sandbox-access-token",
        "MERCHANT12345678",
        "sandbox"
      )
    ).rejects.toMatchObject({
      code: "MERCHANT_MISMATCH",
    });
  });

  it("rejects incomplete merchant responses", async () => {
    mockFetch({ merchant: {} });

    await expect(
      verifySquareMerchant(
        "sandbox-access-token",
        "MERCHANT12345678",
        "sandbox"
      )
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("handles provider errors safely", async () => {
    mockFetch({ errors: [{ detail: "Sensitive provider detail" }] }, 401);

    await expect(
      verifySquareMerchant(
        "sandbox-access-token",
        "MERCHANT12345678",
        "sandbox"
      )
    ).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      message: "Square could not verify this merchant account.",
    });
  });

  it("handles network failures safely", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("Sensitive network detail"))
    );

    await expect(
      verifySquareMerchant(
        "sandbox-access-token",
        "MERCHANT12345678",
        "sandbox"
      )
    ).rejects.toMatchObject({
      code: "NETWORK_ERROR",
      message: "Unable to contact Square merchant service.",
    });
  });
});


describe("listSquareLocations", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const mockFetch = (response: unknown, status = 200) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(response), { status })
      )
    );
  };

  it("retrieves and sanitizes Sandbox business locations", async () => {
    mockFetch({
      locations: [
        {
          id: "LOCATION123",
          name: "The Face Doctress",
          status: "ACTIVE",
          address: {
            address_line_1: "123 Main Street",
            locality: "Charlotte",
            administrative_district_level_1: "NC",
            postal_code: "28202",
            country: "US",
          },
          sensitive_extra_field: "must not be returned",
        },
      ],
    });

    await expect(
      listSquareLocations("sandbox-access-token", "sandbox")
    ).resolves.toEqual({
      locations: [
        {
          id: "LOCATION123",
          name: "The Face Doctress",
          status: "ACTIVE",
          address: {
            addressLine1: "123 Main Street",
            locality: "Charlotte",
            administrativeDistrictLevel1: "NC",
            postalCode: "28202",
            country: "US",
          },
        },
      ],
    });

    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("connect.squareupsandbox.com/v2/locations"),
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          Authorization: "Bearer sandbox-access-token",
          "Square-Version": "2026-12-16",
        }),
        cache: "no-store",
      })
    );
  });

  it("retrieves multiple locations independently without mixing their data", async () => {
    mockFetch({
      locations: [
        {
          id: "LOCATION_CHARLOTTE",
          name: "The Face Doctress - Charlotte",
          status: "ACTIVE",
          address: {
            locality: "Charlotte",
            administrative_district_level_1: "NC",
            country: "US",
          },
        },
        {
          id: "LOCATION_ATLANTA",
          name: "The Face Doctress - Atlanta",
          status: "INACTIVE",
          address: {
            locality: "Atlanta",
            administrative_district_level_1: "GA",
            country: "US",
          },
        },
      ],
    });

    const result = await listSquareLocations(
      "sandbox-access-token",
      "sandbox"
    );

    expect(result.locations).toHaveLength(2);

    expect(result.locations[0]).toEqual({
      id: "LOCATION_CHARLOTTE",
      name: "The Face Doctress - Charlotte",
      status: "ACTIVE",
      address: {
        locality: "Charlotte",
        administrativeDistrictLevel1: "NC",
        country: "US",
      },
    });

    expect(result.locations[1]).toEqual({
      id: "LOCATION_ATLANTA",
      name: "The Face Doctress - Atlanta",
      status: "INACTIVE",
      address: {
        locality: "Atlanta",
        administrativeDistrictLevel1: "GA",
        country: "US",
      },
    });
  });

  it("uses the Production endpoint when configured", async () => {
    mockFetch({ locations: [] });

    await listSquareLocations("production-access-token", "production");

    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("connect.squareup.com/v2/locations"),
      expect.any(Object)
    );
  });

  it("accepts an account with no locations", async () => {
    mockFetch({ locations: [] });

    await expect(
      listSquareLocations("sandbox-access-token", "sandbox")
    ).resolves.toEqual({ locations: [] });
  });

  it("rejects invalid input", async () => {
    await expect(
      listSquareLocations("", "sandbox")
    ).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });

  it("rejects incomplete location responses", async () => {
    mockFetch({});

    await expect(
      listSquareLocations("sandbox-access-token", "sandbox")
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("rejects locations with missing required fields", async () => {
    mockFetch({
      locations: [{ id: "LOCATION123", name: "Incomplete location" }],
    });

    await expect(
      listSquareLocations("sandbox-access-token", "sandbox")
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("handles provider errors safely", async () => {
    mockFetch({ errors: [{ detail: "Sensitive provider detail" }] }, 401);

    await expect(
      listSquareLocations("sandbox-access-token", "sandbox")
    ).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      message: "Square could not retrieve business locations.",
    });
  });

  it("handles network failures safely", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("Sensitive network detail"))
    );

    await expect(
      listSquareLocations("sandbox-access-token", "sandbox")
    ).rejects.toMatchObject({
      code: "NETWORK_ERROR",
      message: "Unable to contact Square location service.",
    });
  });
});
