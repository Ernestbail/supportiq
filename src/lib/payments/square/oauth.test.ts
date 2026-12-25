import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  buildSquareAuthorizationUrl,
  getSquareOAuthConfig,
  SquareOAuthConfigurationError,
} from "./oauth";

const validState = "a".repeat(64);

const sandboxConfig = {
  applicationId: "sandbox-app-id",
  applicationSecret: "sandbox-test-secret",
  redirectUri: "http://localhost:3000/api/payment-connections/square/callback",
  environment: "sandbox" as const,
};

const productionConfig = {
  applicationId: "production-app-id",
  applicationSecret: "production-test-secret",
  redirectUri: "https://example.com/api/payment-connections/square/callback",
  environment: "production" as const,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Square OAuth", () => {
  it("builds a Sandbox authorization URL", () => {
    const result = new URL(
      buildSquareAuthorizationUrl(validState, sandboxConfig)
    );

    expect(result.origin).toBe("https://connect.squareupsandbox.com");
    expect(result.pathname).toBe("/oauth2/authorize");
    expect(result.searchParams.get("client_id")).toBe("sandbox-app-id");
    expect(result.searchParams.get("state")).toBe(validState);
    expect(result.searchParams.get("session")).toBeNull();
  });

  it("builds a Production authorization URL", () => {
    const result = new URL(
      buildSquareAuthorizationUrl(validState, productionConfig)
    );

    expect(result.origin).toBe("https://connect.squareup.com");
    expect(result.searchParams.get("client_id")).toBe("production-app-id");
    expect(result.searchParams.get("state")).toBe(validState);
    expect(result.searchParams.get("session")).toBe("false");
  });

  it("requests only the intended read permissions", () => {
    const result = new URL(
      buildSquareAuthorizationUrl(validState, sandboxConfig)
    );

    expect(result.searchParams.get("scope")?.split(" ")).toEqual([
      "MERCHANT_PROFILE_READ",
      "PAYMENTS_READ",
      "ORDERS_READ",
      "CUSTOMERS_READ",
    ]);
  });

  it("rejects an invalid OAuth state", () => {
    expect(() =>
      buildSquareAuthorizationUrl("invalid-state", sandboxConfig)
    ).toThrow("A valid OAuth state token is required.");
  });

  it("rejects missing environment configuration", () => {
    vi.stubEnv("SQUARE_APPLICATION_ID", "");
    vi.stubEnv("SQUARE_APPLICATION_SECRET", "");
    vi.stubEnv("SQUARE_REDIRECT_URI", "");
    vi.stubEnv("SQUARE_ENVIRONMENT", "");

    expect(() => getSquareOAuthConfig()).toThrow(
      SquareOAuthConfigurationError
    );
  });


  it("rejects a missing application secret", () => {
    vi.stubEnv("SQUARE_APPLICATION_ID", "test-app");
    vi.stubEnv("SQUARE_APPLICATION_SECRET", "");
    vi.stubEnv("SQUARE_REDIRECT_URI", "http://localhost:3000/api/payment-connections/square/callback");
    vi.stubEnv("SQUARE_ENVIRONMENT", "sandbox");

    expect(() => getSquareOAuthConfig()).toThrow(
      SquareOAuthConfigurationError
    );
  });

  it("rejects an unsupported environment", () => {
    vi.stubEnv("SQUARE_APPLICATION_ID", "test-app");
    vi.stubEnv("SQUARE_APPLICATION_SECRET", "test-secret");
    vi.stubEnv("SQUARE_REDIRECT_URI", "http://localhost:3000/api/payment-connections/square/callback");
    vi.stubEnv("SQUARE_ENVIRONMENT", "invalid");

    expect(() => getSquareOAuthConfig()).toThrow(
      "Square environment must be sandbox or production."
    );
  });

  it("rejects insecure Production redirect URLs", () => {
    vi.stubEnv("SQUARE_APPLICATION_ID", "test-app");
    vi.stubEnv("SQUARE_APPLICATION_SECRET", "test-secret");
    vi.stubEnv("SQUARE_REDIRECT_URI", "http://example.com/callback");
    vi.stubEnv("SQUARE_ENVIRONMENT", "production");

    expect(() => getSquareOAuthConfig()).toThrow(
      "Production Square redirect URI must use HTTPS."
    );
  });

  it("rejects a redirect URI with an incorrect callback path", () => {
    vi.stubEnv("SQUARE_APPLICATION_ID", "test-app");
    vi.stubEnv("SQUARE_APPLICATION_SECRET", "test-secret");
    vi.stubEnv("SQUARE_REDIRECT_URI", "http://localhost:3000/api/payment-connections/square/incorrect");
    vi.stubEnv("SQUARE_ENVIRONMENT", "sandbox");

    expect(() => getSquareOAuthConfig()).toThrow(
      "Square redirect URI must use the exact callback path without query parameters or fragments."
    );
  });

  it("rejects a redirect URI containing query parameters", () => {
    vi.stubEnv("SQUARE_APPLICATION_ID", "test-app");
    vi.stubEnv("SQUARE_APPLICATION_SECRET", "test-secret");
    vi.stubEnv(
      "SQUARE_REDIRECT_URI",
      "http://localhost:3000/api/payment-connections/square/callback?next=/dashboard"
    );
    vi.stubEnv("SQUARE_ENVIRONMENT", "sandbox");

    expect(() => getSquareOAuthConfig()).toThrow(
      "Square redirect URI must use the exact callback path without query parameters or fragments."
    );
  });

  it("rejects a redirect URI containing a fragment", () => {
    vi.stubEnv("SQUARE_APPLICATION_ID", "test-app");
    vi.stubEnv("SQUARE_APPLICATION_SECRET", "test-secret");
    vi.stubEnv(
      "SQUARE_REDIRECT_URI",
      "http://localhost:3000/api/payment-connections/square/callback#dashboard"
    );
    vi.stubEnv("SQUARE_ENVIRONMENT", "sandbox");

    expect(() => getSquareOAuthConfig()).toThrow(
      "Square redirect URI must use the exact callback path without query parameters or fragments."
    );
  });

});
