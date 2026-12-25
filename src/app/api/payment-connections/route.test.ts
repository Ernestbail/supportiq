
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  maybeSingle: vi.fn(),
  order: vi.fn(),
  from: vi.fn(),
  initiateSquareOAuth: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: mocks.getUser },
    from: mocks.from,
  })),
}));

vi.mock("@/lib/payments/square/initiate", () => ({
  initiateSquareOAuth: mocks.initiateSquareOAuth,
  SquareOAuthInitiationError: class extends Error {
    status: number;

    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
}));

import { GET, POST } from "./route";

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

function request(id = businessId) {
  return new Request(
    `http://localhost/api/payment-connections?businessId=${id}`
  );
}

function setup(role = "owner") {
  const membershipQuery = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: mocks.maybeSingle,
  };

  const connectionsQuery = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: mocks.order,
  };

  mocks.from.mockImplementation((table: string) => {
    if (table === "business_members") return membershipQuery;
    if (table === "business_payment_connections") return connectionsQuery;
    throw new Error(`Unexpected table: ${table}`);
  });

  mocks.maybeSingle.mockResolvedValue({
    data: { role },
    error: null,
  });

  mocks.order.mockResolvedValue({
    data: [connection],
    error: null,
  });

  return { membershipQuery, connectionsQuery };
}

describe("Payment connections API", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.getUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
  });

  it("rejects unauthenticated requests", async () => {
    setup();

    mocks.getUser.mockResolvedValue({
      data: { user: null },
      error: null,
    });

    const response = await GET(request());

    expect(response.status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("rejects invalid business IDs", async () => {
    setup();

    const response = await GET(request("invalid-id"));

    expect(response.status).toBe(400);
    expect(mocks.maybeSingle).not.toHaveBeenCalled();
    expect(mocks.order).not.toHaveBeenCalled();
  });

  it("rejects agents", async () => {
    setup("agent");

    const response = await GET(request());

    expect(response.status).toBe(403);
    expect(mocks.order).not.toHaveBeenCalled();
  });

  it("rejects users without business membership", async () => {
    setup();

    mocks.maybeSingle.mockResolvedValue({
      data: null,
      error: null,
    });

    const response = await GET(request());

    expect(response.status).toBe(403);
    expect(mocks.order).not.toHaveBeenCalled();
  });

  it.each(["owner", "admin"])(
    "allows business %s users to view connections",
    async (role) => {
      const { connectionsQuery } = setup(role);

      const response = await GET(request());

      expect(response.status).toBe(200);

      const body = await response.json();

      expect(body.connections).toEqual([connection]);

      expect(connectionsQuery.eq).toHaveBeenCalledWith(
        "business_id",
        businessId
      );
    }
  );

  it("does not expose Vault references or credentials", async () => {
    setup();

    const response = await GET(request());
    const body = await response.json();

    const serialized = JSON.stringify(body);

    expect(serialized).not.toContain("vault_secret_id");
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("decrypted_secret");
  });

  it("does not query connections when membership verification fails", async () => {
    setup();

    mocks.maybeSingle.mockResolvedValue({
      data: null,
      error: { code: "DATABASE_ERROR" },
    });

    const response = await GET(request());

    expect(response.status).toBe(500);
    expect(mocks.order).not.toHaveBeenCalled();
  });

  it("returns a safe error when connection lookup fails", async () => {
    setup();

    mocks.order.mockResolvedValue({
      data: null,
      error: { code: "DATABASE_ERROR" },
    });

    const response = await GET(request());

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Unable to load payment connections.",
    });
  });
  it("rejects POST requests from another origin", async () => {
    const response = await POST(
      new Request("http://localhost/api/payment-connections", {
        method: "POST",
        headers: {
          origin: "https://attacker.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({ businessId }),
      })
    );

    expect(response.status).toBe(403);
    expect(mocks.initiateSquareOAuth).not.toHaveBeenCalled();
  });

  it("rejects POST requests without an Origin header", async () => {
    const response = await POST(
      new Request("http://localhost/api/payment-connections", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ businessId }),
      })
    );

    expect(response.status).toBe(403);
    expect(mocks.initiateSquareOAuth).not.toHaveBeenCalled();
  });

  it("rejects invalid JSON", async () => {
    const response = await POST(
      new Request("http://localhost/api/payment-connections", {
        method: "POST",
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
        },
        body: "{invalid",
      })
    );

    expect(response.status).toBe(400);
    expect(mocks.initiateSquareOAuth).not.toHaveBeenCalled();
  });

  it("rejects invalid business IDs", async () => {
    const response = await POST(
      new Request("http://localhost/api/payment-connections", {
        method: "POST",
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
        },
        body: JSON.stringify({ businessId: "invalid-id" }),
      })
    );

    expect(response.status).toBe(400);
    expect(mocks.initiateSquareOAuth).not.toHaveBeenCalled();
  });

  it("returns the Square authorization URL without caching it", async () => {
    mocks.initiateSquareOAuth.mockResolvedValue({
      connectionId: "33333333-3333-4333-8333-333333333333",
      authorizationUrl:
        "https://connect.squareupsandbox.com/oauth2/authorize?state=test",
    });

    const response = await POST(
      new Request("http://localhost/api/payment-connections", {
        method: "POST",
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
        },
        body: JSON.stringify({ businessId }),
      })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    expect(await response.json()).toEqual({
      connectionId: "33333333-3333-4333-8333-333333333333",
      authorizationUrl:
        "https://connect.squareupsandbox.com/oauth2/authorize?state=test",
    });

    expect(mocks.initiateSquareOAuth).toHaveBeenCalledWith(businessId);
  });

  it("does not expose unexpected service errors", async () => {
    mocks.initiateSquareOAuth.mockRejectedValue(
      new Error("Sensitive internal details")
    );

    const response = await POST(
      new Request("http://localhost/api/payment-connections", {
        method: "POST",
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
        },
        body: JSON.stringify({ businessId }),
      })
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Unable to start Square authorization.",
    });
  });

});
