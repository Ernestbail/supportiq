import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSquareOAuthConfig: vi.fn(),
  exchangeSquareAuthorizationCode: vi.fn(),
  verifySquareTokenStatus: vi.fn(),
  verifySquareMerchant: vi.fn(),
  createAdminClient: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("next/server", () => ({
  connection: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

vi.mock("@/lib/payments/square/oauth", () => ({
  getSquareOAuthConfig: mocks.getSquareOAuthConfig,
}));

vi.mock("@/lib/payments/square/token", () => ({
  exchangeSquareAuthorizationCode: mocks.exchangeSquareAuthorizationCode,
}));

vi.mock("@/lib/payments/square/token-status", () => ({
  verifySquareTokenStatus: mocks.verifySquareTokenStatus,
}));

vi.mock("@/lib/payments/square/merchant", () => ({
  verifySquareMerchant: mocks.verifySquareMerchant,
}));

import { createHash } from "node:crypto";
import { GET } from "./route";

const state = "a".repeat(64);
const authorizationCode = "square-authorization-code";
const merchantId = "merchant-12345678";
const accessToken = "square-access-token";
const vaultSecretId = "44444444-4444-4444-8444-444444444444";

const redirectUri =
  "http://localhost:3000/api/payment-connections/square/callback";

const credential = {
  provider: "square",
  environment: "sandbox",
  application_id: "square-application-id",
  merchant_id: merchantId,
  access_token: accessToken,
  refresh_token: "square-refresh-token",
  token_type: "bearer",
  expires_at: "2027-12-31T00:00:00.000Z",
};

function makeRequest(query = "") {
  return new Request(
    `http://localhost:3000/api/payment-connections/square/callback${query}`
  );
}

function expectSecureRedirect(response: Response, status: string) {
  expect(response.status).toBe(303);

  const location = response.headers.get("Location");
  expect(location).toBeTruthy();

  const destination = new URL(location!);

  expect(destination.origin).toBe("http://localhost:3000");
  expect(destination.pathname).toBe("/");
  expect(destination.searchParams.get("paymentConnection")).toBe(status);

  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Pragma")).toBe("no-cache");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
}

describe("Square OAuth callback", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.getSquareOAuthConfig.mockReturnValue({
      applicationId: "square-application-id",
      applicationSecret: "square-application-secret",
      redirectUri,
      environment: "sandbox",
    });

    mocks.exchangeSquareAuthorizationCode.mockResolvedValue({
      merchantId,
      credential,
    });

    mocks.verifySquareTokenStatus.mockResolvedValue({
      applicationId: "square-application-id",
      merchantId,
    });

    mocks.verifySquareMerchant.mockResolvedValue({
      merchantId,
    });

    mocks.rpc.mockResolvedValue({
      data: vaultSecretId,
      error: null,
    });

    mocks.createAdminClient.mockReturnValue({
      rpc: mocks.rpc,
    });
  });

  it("completes authorization and redirects without exposing credentials", async () => {
    const response = await GET(
      makeRequest(`?code=${authorizationCode}&state=${state}`)
    );

    expectSecureRedirect(response, "connected");

    expect(mocks.exchangeSquareAuthorizationCode).toHaveBeenCalledWith(
      authorizationCode
    );

    expect(mocks.verifySquareTokenStatus).toHaveBeenCalledWith(
      accessToken,
      "square-application-id",
      merchantId,
      "sandbox"
    );

    expect(mocks.verifySquareMerchant).toHaveBeenCalledWith(
      accessToken,
      merchantId,
      "sandbox"
    );

    const expectedStateHash = createHash("sha256")
      .update(state, "utf8")
      .digest("hex");

    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.rpc).toHaveBeenCalledWith(
      "complete_business_payment_connection",
      {
        p_state_hash: expectedStateHash,
        p_provider: "square",
        p_external_account_id: merchantId,
        p_credential: credential,
      }
    );

    const responseText = await response.text();

    expect(responseText).not.toContain(state);
    expect(responseText).not.toContain(accessToken);
    expect(responseText).not.toContain(credential.refresh_token);
    expect(responseText).not.toContain(vaultSecretId);
    expect(response.headers.get("Location")).not.toContain(state);
    expect(response.headers.get("Location")).not.toContain(vaultSecretId);
  });

  it("rejects a missing authorization code", async () => {
    const response = await GET(makeRequest(`?state=${state}`));

    expectSecureRedirect(response, "error");
    expect(mocks.exchangeSquareAuthorizationCode).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects a missing state", async () => {
    const response = await GET(
      makeRequest(`?code=${authorizationCode}`)
    );

    expectSecureRedirect(response, "error");
    expect(mocks.exchangeSquareAuthorizationCode).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects a malformed state", async () => {
    const response = await GET(
      makeRequest(`?code=${authorizationCode}&state=invalid`)
    );

    expectSecureRedirect(response, "error");
    expect(mocks.exchangeSquareAuthorizationCode).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("handles Square authorization denial without exposing provider details", async () => {
    const response = await GET(
      makeRequest("?error=access_denied&error_description=sensitive-provider-detail")
    );

    expectSecureRedirect(response, "error");
    expect(mocks.exchangeSquareAuthorizationCode).not.toHaveBeenCalled();

    expect(response.headers.get("Location")).not.toContain(
      "sensitive-provider-detail"
    );
  });

  it("redirects safely when code exchange fails", async () => {
    mocks.exchangeSquareAuthorizationCode.mockRejectedValue(
      new Error("Sensitive token exchange details")
    );

    const response = await GET(
      makeRequest(`?code=${authorizationCode}&state=${state}`)
    );

    expectSecureRedirect(response, "error");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("does not complete the connection when token verification fails", async () => {
    mocks.verifySquareTokenStatus.mockRejectedValue(
      new Error("Token verification failed")
    );

    const response = await GET(
      makeRequest(`?code=${authorizationCode}&state=${state}`)
    );

    expectSecureRedirect(response, "error");
    expect(mocks.verifySquareMerchant).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("does not complete the connection when merchant verification fails", async () => {
    mocks.verifySquareMerchant.mockRejectedValue(
      new Error("Merchant verification failed")
    );

    const response = await GET(
      makeRequest(`?code=${authorizationCode}&state=${state}`)
    );

    expectSecureRedirect(response, "error");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("does not complete the connection when the verified merchant differs", async () => {
    mocks.verifySquareMerchant.mockResolvedValue({
      merchantId: "different-merchant-id",
    });

    const response = await GET(
      makeRequest(`?code=${authorizationCode}&state=${state}`)
    );

    expectSecureRedirect(response, "error");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("redirects safely when the completion RPC fails", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: "Sensitive database error" },
    });

    const response = await GET(
      makeRequest(`?code=${authorizationCode}&state=${state}`)
    );

    expectSecureRedirect(response, "error");
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });

  it("does not call the separate state-consumption RPC", async () => {
    const response = await GET(
      makeRequest(`?code=${authorizationCode}&state=${state}`)
    );

    expectSecureRedirect(response, "connected");

    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc.mock.calls[0][0]).toBe(
      "complete_business_payment_connection"
    );
  });

  it("rejects duplicate authorization codes", async () => {
    const response = await GET(
      makeRequest(`?code=${authorizationCode}&code=another-code&state=${state}`)
    );

    expectSecureRedirect(response, "error");
    expect(mocks.exchangeSquareAuthorizationCode).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects duplicate OAuth state parameters", async () => {
    const response = await GET(
      makeRequest(`?code=${authorizationCode}&state=${state}&state=${state}`)
    );

    expectSecureRedirect(response, "error");
    expect(mocks.exchangeSquareAuthorizationCode).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects provider error details without an error parameter", async () => {
    const response = await GET(
      makeRequest(
        `?code=${authorizationCode}&state=${state}&error_description=sensitive-detail`
      )
    );

    expectSecureRedirect(response, "error");
    expect(mocks.exchangeSquareAuthorizationCode).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects an error URI without an error parameter", async () => {
    const response = await GET(
      makeRequest(
        `?code=${authorizationCode}&state=${state}&error_uri=https://example.com/details`
      )
    );

    expectSecureRedirect(response, "error");
    expect(mocks.exchangeSquareAuthorizationCode).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

});
