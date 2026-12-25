import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  authorizeBusinessAccess: vi.fn(),
  createAdminClient: vi.fn(),
  rpc: vi.fn(),
  buildSquareAuthorizationUrl: vi.fn(),
}));

vi.mock("../authorization", () => {
  class BusinessAuthorizationError extends Error {
    constructor(
      message: string,
      public readonly status: 400 | 401 | 403 | 500
    ) {
      super(message);
      this.name = "BusinessAuthorizationError";
    }
  }

  return {
    authorizeBusinessAccess: mocks.authorizeBusinessAccess,
    BusinessAuthorizationError,
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

vi.mock("./oauth", () => ({
  buildSquareAuthorizationUrl: mocks.buildSquareAuthorizationUrl,
}));

import { BusinessAuthorizationError } from "../authorization";
import {
  initiateSquareOAuth,
  SquareOAuthInitiationError,
} from "./initiate";

const businessId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";

const authorizationUrl =
  "https://connect.squareupsandbox.com/oauth2/authorize?state=test";

const mockSupabase = {};

const mockAdmin = {
  rpc: mocks.rpc,
};

function authorizedAccess() {
  mocks.authorizeBusinessAccess.mockResolvedValue({
    businessId,
    userId,
    role: "owner",
    supabase: mockSupabase,
  });
}

describe("Square OAuth initiation", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    authorizedAccess();

    mocks.createAdminClient.mockReturnValue(mockAdmin);

    mocks.buildSquareAuthorizationUrl.mockReturnValue(
      authorizationUrl
    );

    mocks.rpc.mockResolvedValue({
      data: connectionId,
      error: null,
    });
  });

  it("rejects an invalid business ID", async () => {
    mocks.authorizeBusinessAccess.mockRejectedValue(
      new BusinessAuthorizationError(
        "A valid business ID is required.",
        400
      )
    );

    await expect(initiateSquareOAuth("invalid-id")).rejects.toMatchObject({
      name: "SquareOAuthInitiationError",
      status: 400,
    });

    expect(mocks.createAdminClient).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated users", async () => {
    mocks.authorizeBusinessAccess.mockRejectedValue(
      new BusinessAuthorizationError(
        "Authentication is required.",
        401
      )
    );

    await expect(initiateSquareOAuth(businessId)).rejects.toMatchObject({
      status: 401,
      message: "Authentication is required.",
    });

    expect(mocks.createAdminClient).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects users without owner or admin permissions", async () => {
    mocks.authorizeBusinessAccess.mockRejectedValue(
      new BusinessAuthorizationError(
        "Business access is not authorized.",
        403
      )
    );

    await expect(initiateSquareOAuth(businessId)).rejects.toMatchObject({
      status: 403,
      message:
        "Only business owners and admins can connect payment accounts.",
    });

    expect(mocks.createAdminClient).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects permission verification failures", async () => {
    mocks.authorizeBusinessAccess.mockRejectedValue(
      new BusinessAuthorizationError(
        "Unable to verify business permissions.",
        500
      )
    );

    await expect(initiateSquareOAuth(businessId)).rejects.toMatchObject({
      status: 500,
      message: "Unable to verify business permissions.",
    });

    expect(mocks.createAdminClient).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("creates a pending connection for an authorized business user", async () => {
    const result = await initiateSquareOAuth(businessId);

    expect(result).toEqual({
      connectionId,
      authorizationUrl,
    });

    expect(mocks.authorizeBusinessAccess).toHaveBeenCalledWith(businessId);
    expect(mocks.buildSquareAuthorizationUrl).toHaveBeenCalledOnce();
    expect(mocks.rpc).toHaveBeenCalledOnce();

    const [functionName, args] = mocks.rpc.mock.calls[0];

    expect(functionName).toBe("create_payment_oauth_state");
    expect(args).toMatchObject({
      p_business_id: businessId,
      p_provider: "square",
      p_actor_user_id: userId,
    });

    expect(args.p_state_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(args.p_expires_at).toBeTruthy();
    expect(result.authorizationUrl).not.toContain(args.p_state_hash);
  });

  it("uses the authorized business and user IDs for the database RPC", async () => {
    mocks.authorizeBusinessAccess.mockResolvedValue({
      businessId: "44444444-4444-4444-8444-444444444444",
      userId: "55555555-5555-4555-8555-555555555555",
      role: "admin",
      supabase: mockSupabase,
    });

    await initiateSquareOAuth(businessId);

    const [, args] = mocks.rpc.mock.calls[0];

    expect(args.p_business_id).toBe(
      "44444444-4444-4444-8444-444444444444"
    );
    expect(args.p_actor_user_id).toBe(
      "55555555-5555-4555-8555-555555555555"
    );
  });

  it("does not create database records when Square configuration is invalid", async () => {
    mocks.buildSquareAuthorizationUrl.mockImplementation(() => {
      throw new Error("Missing Square configuration");
    });

    await expect(initiateSquareOAuth(businessId)).rejects.toBeInstanceOf(
      SquareOAuthInitiationError
    );

    expect(mocks.createAdminClient).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("handles database failures without exposing internal details", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: "Sensitive database details" },
    });

    await expect(initiateSquareOAuth(businessId)).rejects.toMatchObject({
      status: 500,
      message: "Unable to start Square authorization. Please try again.",
    });
  });

  it("rejects an invalid connection ID returned by the database", async () => {
    mocks.rpc.mockResolvedValue({
      data: "not-a-valid-uuid",
      error: null,
    });

    await expect(initiateSquareOAuth(businessId)).rejects.toMatchObject({
      status: 500,
      message: "Unable to start Square authorization. Please try again.",
    });
  });

  it("preserves unexpected authorization errors", async () => {
    mocks.authorizeBusinessAccess.mockRejectedValue(
      new Error("Unexpected internal failure")
    );

    await expect(initiateSquareOAuth(businessId)).rejects.toThrow(
      "Unexpected internal failure"
    );

    expect(mocks.createAdminClient).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
