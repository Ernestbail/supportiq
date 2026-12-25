import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

vi.mock("./oauth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./oauth")>();

  return {
    ...actual,
    getSquareOAuthConfig: vi.fn(),
  };
});

import {
  exchangeSquareAuthorizationCode,
  SquareTokenExchangeError,
  SQUARE_API_VERSION,
} from "./token";

import {
  getSquareOAuthConfig,
  SquareOAuthConfigurationError,
} from "./oauth";

const sandboxConfig = {
  applicationId: "sandbox-app-id",
  applicationSecret: "sandbox-test-secret",
  redirectUri: "http://localhost:3000/callback",
  environment: "sandbox" as const,
};

const productionConfig = {
  applicationId: "production-app-id",
  applicationSecret: "production-test-secret",
  redirectUri: "https://example.com/callback",
  environment: "production" as const,
};

const validTokenResponse = {
  access_token: "sandbox-access-token",
  refresh_token: "sandbox-refresh-token",
  token_type: "bearer",
  expires_at: "2099-01-01T00:00:00Z",
  merchant_id: "merchant-test-123456",
};

function mockResponse(
  body: unknown,
  options: { ok?: boolean; status?: number } = {}
) {
  return {
    ok: options.ok ?? true,
    status: options.status ?? 200,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

describe("Square token exchange", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(getSquareOAuthConfig).mockReturnValue(sandboxConfig);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("exchanges a Sandbox authorization code successfully", async () => {
    fetchMock.mockResolvedValue(mockResponse(validTokenResponse));

    const result = await exchangeSquareAuthorizationCode("test-auth-code");

    expect(result.merchantId).toBe("merchant-test-123456");
    expect(result.credential.provider).toBe("square");
    expect(result.credential.environment).toBe("sandbox");
    expect(result.credential.access_token).toBe("sandbox-access-token");
    expect(result.credential.refresh_token).toBe("sandbox-refresh-token");
    expect(result.credential.application_id).toBe("sandbox-app-id");
  });

  it("uses the Production token endpoint", async () => {
    vi.mocked(getSquareOAuthConfig).mockReturnValue(productionConfig);
    fetchMock.mockResolvedValue(mockResponse(validTokenResponse));

    await exchangeSquareAuthorizationCode("test-auth-code");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://connect.squareup.com/oauth2/token",
      expect.any(Object)
    );
  });

  it("uses the Sandbox token endpoint", async () => {
    fetchMock.mockResolvedValue(mockResponse(validTokenResponse));

    await exchangeSquareAuthorizationCode("test-auth-code");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://connect.squareupsandbox.com/oauth2/token",
      expect.any(Object)
    );
  });

  it("sends the expected headers and authorization payload", async () => {
    fetchMock.mockResolvedValue(mockResponse(validTokenResponse));

    await exchangeSquareAuthorizationCode("test-auth-code");

    const [, request] = fetchMock.mock.calls[0];

    expect(request.headers["Content-Type"]).toBe("application/json");
    expect(request.headers["Square-Version"]).toBe(SQUARE_API_VERSION);
    expect(request.cache).toBe("no-store");

    expect(JSON.parse(request.body)).toEqual({
      client_id: "sandbox-app-id",
      client_secret: "sandbox-test-secret",
      code: "test-auth-code",
      grant_type: "authorization_code",
    });
  });

  it("rejects an empty authorization code", async () => {
    await expect(
      exchangeSquareAuthorizationCode("")
    ).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an authorization code that is too long", async () => {
    await expect(
      exchangeSquareAuthorizationCode("a".repeat(192))
    ).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps missing OAuth configuration to CONFIGURATION_ERROR", async () => {
    vi.mocked(getSquareOAuthConfig).mockImplementation(() => {
      throw new SquareOAuthConfigurationError("Configuration missing");
    });

    await expect(
      exchangeSquareAuthorizationCode("test-auth-code")
    ).rejects.toMatchObject({
      name: "SquareTokenExchangeError",
      code: "CONFIGURATION_ERROR",
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("handles Square authorization failures safely", async () => {
    fetchMock.mockResolvedValue(
      mockResponse(
        { message: "Sensitive provider error" },
        { ok: false, status: 401 }
      )
    );

    await expect(
      exchangeSquareAuthorizationCode("test-auth-code")
    ).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
    });
  });

  it("rejects malformed JSON responses", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: vi.fn().mockRejectedValue(new Error("Invalid JSON")),
    });

    await expect(
      exchangeSquareAuthorizationCode("test-auth-code")
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("rejects incomplete token responses", async () => {
    fetchMock.mockResolvedValue(
      mockResponse({
        access_token: "access-token",
        merchant_id: "merchant-test-123456",
      })
    );

    await expect(
      exchangeSquareAuthorizationCode("test-auth-code")
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("rejects expired access tokens", async () => {
    fetchMock.mockResolvedValue(
      mockResponse({
        ...validTokenResponse,
        expires_at: "2020-01-01T00:00:00Z",
      })
    );

    await expect(
      exchangeSquareAuthorizationCode("test-auth-code")
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("rejects unexpected token types", async () => {
    fetchMock.mockResolvedValue(
      mockResponse({
        ...validTokenResponse,
        token_type: "mac",
      })
    );

    await expect(
      exchangeSquareAuthorizationCode("test-auth-code")
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("handles network failures without exposing sensitive details", async () => {
    fetchMock.mockRejectedValue(
      new Error("Network failure with sensitive details")
    );

    await expect(
      exchangeSquareAuthorizationCode("test-auth-code")
    ).rejects.toMatchObject({
      code: "NETWORK_ERROR",
      message: "Unable to contact Square token service.",
    });
  });

  it("does not expose provider error details", async () => {
    fetchMock.mockResolvedValue(
      mockResponse(
        { message: "Sensitive application credential details" },
        { ok: false, status: 400 }
      )
    );

    try {
      await exchangeSquareAuthorizationCode("test-auth-code");
      throw new Error("Expected token exchange to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(SquareTokenExchangeError);
      expect((error as Error).message).not.toContain("Sensitive");
    }
  });
});
