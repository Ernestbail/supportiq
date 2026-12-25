import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  membershipMaybeSingle: vi.fn(),
  connectionMaybeSingle: vi.fn(),
  from: vi.fn(),
  getPaymentProviderCredential: vi.fn(),
  getSquareOAuthConfig: vi.fn(),
  verifySquareTokenStatus: vi.fn(),
  listSquareLocations: vi.fn(),
  adminFrom: vi.fn(),
  adminUpsert: vi.fn(),
  adminSelect: vi.fn(),
  adminSingle: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: mocks.getUser },
    from: mocks.from,
  })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: mocks.adminFrom }),
}));

vi.mock("@/lib/payments/credentials", () => ({
  getPaymentProviderCredential: mocks.getPaymentProviderCredential,
}));

vi.mock("@/lib/payments/square/oauth", () => ({
  getSquareOAuthConfig: mocks.getSquareOAuthConfig,
}));

vi.mock("@/lib/payments/square/token-status", () => ({
  verifySquareTokenStatus: mocks.verifySquareTokenStatus,
}));

vi.mock("@/lib/payments/square/merchant", () => ({
  listSquareLocations: mocks.listSquareLocations,
}));

import { GET, POST } from "./route";

const businessId = "11111111-1111-4111-8111-111111111111";
const connectionId = "33333333-3333-4333-8333-333333333333";
const merchantId = "MERCHANT12345678";
const accessToken = "sandbox-access-token";

const locations = [
  {
    id: "LOCATION123",
    name: "The Face Doctress",
    status: "ACTIVE",
    address: {
      locality: "Charlotte",
      country: "US",
    },
  },
];

const credential = {
  provider: "square",
  environment: "sandbox",
  application_id: "sandbox-app-id",
  merchant_id: merchantId,
  access_token: accessToken,
  refresh_token: "sandbox-refresh-token",
  token_type: "bearer",
  expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
};

function request(
  business = businessId,
  connection = connectionId
) {
  return new NextRequest(
    `http://localhost/api/payment-connections/square/locations?businessId=${business}&connectionId=${connection}`
  );
}

function postRequest(body: unknown) {
  return new NextRequest("http://localhost/api/payment-connections/square/locations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function setup(role = "owner") {
  mocks.adminFrom.mockReturnValue({
    upsert: mocks.adminUpsert,
  });
  mocks.adminUpsert.mockReturnValue({
    select: mocks.adminSelect,
  });
  mocks.adminSelect.mockReturnValue({
    single: mocks.adminSingle,
  });
  mocks.adminSingle.mockResolvedValue({
    data: {
      id: "mapping-1",
      business_id: businessId,
      connection_id: connectionId,
      square_location_id: "LOCATION123",
      location_name: "The Face Doctress",
      is_active: true,
    },
    error: null,
  });

  const membershipQuery = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: mocks.membershipMaybeSingle,
  };

  const connectionQuery = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: mocks.connectionMaybeSingle,
  };

  mocks.from.mockImplementation((table: string) => {
    if (table === "business_members") return membershipQuery;
    if (table === "business_payment_connections") return connectionQuery;
    throw new Error(`Unexpected table: ${table}`);
  });

  mocks.membershipMaybeSingle.mockResolvedValue({
    data: { role },
    error: null,
  });

  mocks.connectionMaybeSingle.mockResolvedValue({
    data: {
      id: connectionId,
      business_id: businessId,
      provider: "square",
      status: "connected",
      external_account_id: merchantId,
    },
    error: null,
  });

  mocks.getPaymentProviderCredential.mockResolvedValue({
    businessId,
    connectionId,
    provider: "square",
    externalAccountId: merchantId,
    credential: JSON.stringify(credential),
  });

  mocks.getSquareOAuthConfig.mockReturnValue({
    environment: "sandbox",
    applicationId: "sandbox-app-id",
    applicationSecret: "test-secret",
  });

  mocks.verifySquareTokenStatus.mockResolvedValue({
    applicationId: "sandbox-app-id",
    merchantId,
    scopes: [
      "MERCHANT_PROFILE_READ",
      "PAYMENTS_READ",
      "ORDERS_READ",
      "CUSTOMERS_READ",
    ],
    expiresAt: credential.expires_at,
  });

  mocks.listSquareLocations.mockResolvedValue({ locations });

  return { membershipQuery, connectionQuery };
}

describe("Square locations API", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.getUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
  });

  it("allows an owner to retrieve sanitized Square locations", async () => {
    setup("owner");

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ locations });

    expect(mocks.getPaymentProviderCredential).toHaveBeenCalledWith(
      businessId,
      connectionId,
      "square"
    );

    expect(mocks.verifySquareTokenStatus).toHaveBeenCalledWith(
      accessToken,
      "sandbox-app-id",
      merchantId,
      "sandbox"
    );

    expect(mocks.listSquareLocations).toHaveBeenCalledWith(
      accessToken,
      "sandbox"
    );
  });

  it("allows an admin to retrieve locations", async () => {
    setup("admin");

    const response = await GET(request());

    expect(response.status).toBe(200);
  });

  it("does not expose access tokens or credentials", async () => {
    setup();

    const response = await GET(request());
    const body = JSON.stringify(await response.json());

    expect(body).not.toContain(accessToken);
    expect(body).not.toContain("refresh-token");
    expect(body).not.toContain("applicationSecret");
    expect(body).not.toContain("credential");
  });

  it("sets headers to prevent caching", async () => {
    setup();

    const response = await GET(request());

    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("pragma")).toBe("no-cache");
  });

  it("rejects unauthenticated requests before database access", async () => {
    setup();

    mocks.getUser.mockResolvedValue({
      data: { user: null },
      error: null,
    });

    const response = await GET(request());

    expect(response.status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("rejects invalid IDs", async () => {
    setup();

    const response = await GET(request("invalid", connectionId));

    expect(response.status).toBe(400);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("rejects agents before retrieving credentials", async () => {
    setup("agent");

    const response = await GET(request());

    expect(response.status).toBe(403);
    expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
  });

  it("rejects users without business membership", async () => {
    setup();

    mocks.membershipMaybeSingle.mockResolvedValue({
      data: null,
      error: null,
    });

    const response = await GET(request());

    expect(response.status).toBe(403);
    expect(mocks.connectionMaybeSingle).not.toHaveBeenCalled();
    expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
  });

  it("returns a safe error when membership lookup fails", async () => {
    setup();

    mocks.membershipMaybeSingle.mockResolvedValue({
      data: null,
      error: { code: "DATABASE_ERROR" },
    });

    const response = await GET(request());

    expect(response.status).toBe(500);
    expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
  });

  it("rejects a connection belonging to another business", async () => {
    setup("owner");

    mocks.connectionMaybeSingle.mockResolvedValue({
      data: null,
      error: null,
    });

    const response = await GET(request());

    expect(response.status).toBe(404);
    expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
    expect(mocks.verifySquareTokenStatus).not.toHaveBeenCalled();
    expect(mocks.listSquareLocations).not.toHaveBeenCalled();
  });

  it("rejects a connection that is not connected", async () => {
    setup();

    mocks.connectionMaybeSingle.mockResolvedValue({
      data: {
        id: connectionId,
        business_id: businessId,
        provider: "square",
        status: "disconnected",
        external_account_id: merchantId,
      },
      error: null,
    });

    const response = await GET(request());

    expect(response.status).toBe(409);
    expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
  });

  it("rejects a connection for another provider", async () => {
    setup();

    mocks.connectionMaybeSingle.mockResolvedValue({
      data: {
        id: connectionId,
        business_id: businessId,
        provider: "stripe",
        status: "connected",
        external_account_id: merchantId,
      },
      error: null,
    });

    const response = await GET(request());

    expect(response.status).toBe(409);
    expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
  });

  it("rejects an expired stored credential", async () => {
    setup();

    mocks.getPaymentProviderCredential.mockResolvedValue({
      businessId,
      connectionId,
      provider: "square",
      externalAccountId: merchantId,
      credential: JSON.stringify({
        ...credential,
        expires_at: "2020-01-01T00:00:00.000Z",
      }),
    });

    const response = await GET(request());

    expect(response.status).toBe(409);
    expect(mocks.verifySquareTokenStatus).not.toHaveBeenCalled();
    expect(mocks.listSquareLocations).not.toHaveBeenCalled();
  });

  it("rejects a merchant mismatch", async () => {
    setup();

    mocks.getPaymentProviderCredential.mockResolvedValue({
      businessId,
      connectionId,
      provider: "square",
      externalAccountId: "DIFFERENTMERCHANT",
      credential: JSON.stringify(credential),
    });

    const response = await GET(request());

    expect(response.status).toBe(409);
    expect(mocks.verifySquareTokenStatus).not.toHaveBeenCalled();
  });

  it("does not return provider error details", async () => {
    setup();

    mocks.listSquareLocations.mockRejectedValue(
      new Error("Sensitive Square provider detail")
    );

    const response = await GET(request());

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error:
        "Unable to retrieve Square locations. Please try again or reconnect Square.",
    });
  });

  it("does not retrieve locations if token verification fails", async () => {
    setup();

    mocks.verifySquareTokenStatus.mockRejectedValue(
      new Error("Sensitive token verification detail")
    );

    const response = await GET(request());

    expect(response.status).toBe(502);
    expect(mocks.listSquareLocations).not.toHaveBeenCalled();
  });

  describe("POST location selection", () => {
    const selection = {
      businessId,
      connectionId,
      squareLocationId: "LOCATION123",
    };

    it("allows an owner to explicitly save a verified active location", async () => {
      setup("owner");

      const response = await POST(postRequest(selection));

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        location: {
          business_id: businessId,
          connection_id: connectionId,
          square_location_id: "LOCATION123",
          is_active: true,
        },
      });
      expect(mocks.adminFrom).toHaveBeenCalledWith("business_square_locations");
      expect(mocks.adminUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          business_id: businessId,
          connection_id: connectionId,
          provider: "square",
          square_location_id: "LOCATION123",
          location_name: "The Face Doctress",
          is_active: true,
          deactivated_at: null,
        }),
        { onConflict: "connection_id,square_location_id" }
      );
    });

    it("allows an admin to explicitly save a verified location", async () => {
      setup("admin");

      const response = await POST(postRequest(selection));

      expect(response.status).toBe(200);
    });

    it("rejects agents before retrieving credentials or using the admin client", async () => {
      setup("agent");

      const response = await POST(postRequest(selection));

      expect(response.status).toBe(403);
      expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
      expect(mocks.adminFrom).not.toHaveBeenCalled();
    });

    it("rejects unauthenticated requests before database access", async () => {
      setup();
      mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });

      const response = await POST(postRequest(selection));

      expect(response.status).toBe(401);
      expect(mocks.from).not.toHaveBeenCalled();
      expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
    });

    it("rejects invalid business, connection, or location IDs", async () => {
      setup();

      const response = await POST(postRequest({
        ...selection,
        squareLocationId: " ",
      }));

      expect(response.status).toBe(400);
      expect(mocks.from).not.toHaveBeenCalled();
      expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
    });

    it("rejects a connection not found within the authorized business", async () => {
      setup();
      mocks.connectionMaybeSingle.mockResolvedValue({ data: null, error: null });

      const response = await POST(postRequest(selection));

      expect(response.status).toBe(404);
      expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
      expect(mocks.adminFrom).not.toHaveBeenCalled();
    });

    it("rejects a disconnected connection before credential retrieval", async () => {
      setup();
      mocks.connectionMaybeSingle.mockResolvedValue({
        data: {
          id: connectionId,
          business_id: businessId,
          provider: "square",
          status: "disconnected",
          external_account_id: merchantId,
        },
        error: null,
      });

      const response = await POST(postRequest(selection));

      expect(response.status).toBe(409);
      expect(mocks.getPaymentProviderCredential).not.toHaveBeenCalled();
      expect(mocks.adminFrom).not.toHaveBeenCalled();
    });

    it("rejects a selected location not returned by the connected Square account", async () => {
      setup();
      const response = await POST(postRequest({
        ...selection,
        squareLocationId: "LOCATION_FROM_ANOTHER_MERCHANT",
      }));

      expect(response.status).toBe(404);
      expect(mocks.adminFrom).not.toHaveBeenCalled();
    });

    it("rejects inactive Square locations", async () => {
      setup();
      mocks.listSquareLocations.mockResolvedValue({
        locations: [{ ...locations[0], status: "INACTIVE" }],
      });

      const response = await POST(postRequest(selection));

      expect(response.status).toBe(409);
      expect(mocks.adminFrom).not.toHaveBeenCalled();
    });

    it("does not save a location when Square token verification fails", async () => {
      setup();
      mocks.verifySquareTokenStatus.mockRejectedValue(
        new Error("Sensitive token detail")
      );

      const response = await POST(postRequest(selection));

      expect(response.status).toBe(502);
      expect(mocks.listSquareLocations).not.toHaveBeenCalled();
      expect(mocks.adminFrom).not.toHaveBeenCalled();
    });

    it("does not expose provider or credential details when saving fails", async () => {
      setup();
      mocks.adminSingle.mockResolvedValue({
        data: null,
        error: { message: "Sensitive database detail" },
      });

      const response = await POST(postRequest(selection));

      expect(response.status).toBe(500);
      const body = JSON.stringify(await response.json());
      expect(body).not.toContain("Sensitive database detail");
      expect(body).not.toContain(accessToken);
    });

    it("sets no-store headers on selection responses", async () => {
      setup();

      const response = await POST(postRequest(selection));

      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("pragma")).toBe("no-cache");
    });
  });

});
