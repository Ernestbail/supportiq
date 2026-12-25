import { afterEach, describe, expect, it, vi } from "vitest";
import {
  verifySquareTokenStatus,
  SquareTokenStatusError,
  REQUIRED_SQUARE_SCOPES,
} from "./token-status";

describe("verifySquareTokenStatus", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const validStatus = () => ({
    client_id: "square-app-123",
    merchant_id: "MERCHANT12345678",
    scopes: [...REQUIRED_SQUARE_SCOPES],
    expires_at: "2099-01-01T00:00:00Z",
  });

  const mockFetch = (payload: unknown, status = 200) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(payload), { status })
      )
    );
  };

  it("verifies a valid Sandbox token", async () => {
    mockFetch(validStatus());

    await expect(
      verifySquareTokenStatus(
        "sandbox-access-token",
        "square-app-123",
        "MERCHANT12345678",
        "sandbox"
      )
    ).resolves.toMatchObject({
      applicationId: "square-app-123",
      merchantId: "MERCHANT12345678",
      scopes: [...REQUIRED_SQUARE_SCOPES],
    });
  });

  it("accepts a token that never expires", async () => {
    mockFetch({
      ...validStatus(),
      expires_at: "",
    });

    await expect(
      verifySquareTokenStatus(
        "sandbox-access-token",
        "square-app-123",
        "MERCHANT12345678",
        "sandbox"
      )
    ).resolves.toMatchObject({
      applicationId: "square-app-123",
      merchantId: "MERCHANT12345678",
      expiresAt: null,
    });
  });

  it("uses the Production endpoint", async () => {
    mockFetch(validStatus());

    await verifySquareTokenStatus(
      "production-access-token",
      "square-app-123",
      "MERCHANT12345678",
      "production"
    );

    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("connect.squareup.com"),
      expect.any(Object)
    );
  });

  it("sends the token and API version in the expected headers", async () => {
    mockFetch(validStatus());

    await verifySquareTokenStatus(
      "sandbox-access-token",
      "square-app-123",
      "MERCHANT12345678",
      "sandbox"
    );

    expect(fetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        method: "POST",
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
      verifySquareTokenStatus(
        "",
        "square-app-123",
        "MERCHANT12345678",
        "sandbox"
      )
    ).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });

  it("rejects a different application ID", async () => {
    mockFetch({
      ...validStatus(),
      client_id: "another-square-app",
    });

    await expect(
      verifySquareTokenStatus(
        "sandbox-access-token",
        "square-app-123",
        "MERCHANT12345678",
        "sandbox"
      )
    ).rejects.toMatchObject({
      code: "APPLICATION_MISMATCH",
    });
  });

  it("rejects a different merchant ID", async () => {
    mockFetch({
      ...validStatus(),
      merchant_id: "OTHERMERCHANT123",
    });

    await expect(
      verifySquareTokenStatus(
        "sandbox-access-token",
        "square-app-123",
        "MERCHANT12345678",
        "sandbox"
      )
    ).rejects.toMatchObject({
      code: "MERCHANT_MISMATCH",
    });
  });

  it("rejects missing required scopes", async () => {
    mockFetch({
      ...validStatus(),
      scopes: ["MERCHANT_PROFILE_READ", "PAYMENTS_READ"],
    });

    await expect(
      verifySquareTokenStatus(
        "sandbox-access-token",
        "square-app-123",
        "MERCHANT12345678",
        "sandbox"
      )
    ).rejects.toMatchObject({
      code: "MISSING_SCOPES",
    });
  });

  it("rejects an expired token", async () => {
    mockFetch({
      ...validStatus(),
      expires_at: "2020-01-01T00:00:00Z",
    });

    await expect(
      verifySquareTokenStatus(
        "sandbox-access-token",
        "square-app-123",
        "MERCHANT12345678",
        "sandbox"
      )
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("rejects incomplete responses", async () => {
    mockFetch({ client_id: "square-app-123" });

    await expect(
      verifySquareTokenStatus(
        "sandbox-access-token",
        "square-app-123",
        "MERCHANT12345678",
        "sandbox"
      )
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("handles provider errors without exposing provider details", async () => {
    mockFetch(
      { errors: [{ detail: "Sensitive provider response" }] },
      401
    );

    await expect(
      verifySquareTokenStatus(
        "sandbox-access-token",
        "square-app-123",
        "MERCHANT12345678",
        "sandbox"
      )
    ).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      message: "Square could not verify the authorization token.",
    });
  });

  it("handles network failures safely", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("Sensitive network detail"))
    );

    await expect(
      verifySquareTokenStatus(
        "sandbox-access-token",
        "square-app-123",
        "MERCHANT12345678",
        "sandbox"
      )
    ).rejects.toMatchObject({
      code: "NETWORK_ERROR",
    });
  });
});
