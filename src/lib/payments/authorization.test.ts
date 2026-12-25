import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  maybeSingle: vi.fn(),
  eq: vi.fn(),
  select: vi.fn(),
  from: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: mocks.getUser },
    from: mocks.from,
  })),
}));

import {
  authorizeBusinessAccess,
  BusinessAuthorizationError,
  PAYMENT_ADMIN_ROLES,
} from "./authorization";

const businessId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";

function setup(role: string | null = "owner") {
  mocks.getUser.mockResolvedValue({
    data: { user: { id: userId } },
    error: null,
  });

  mocks.maybeSingle.mockResolvedValue({
    data: role ? { role } : null,
    error: null,
  });

  mocks.eq.mockReturnValue({
    eq: mocks.eq,
    maybeSingle: mocks.maybeSingle,
  });

  mocks.select.mockReturnValue({
    eq: mocks.eq,
  });

  mocks.from.mockReturnValue({
    select: mocks.select,
  });
}

describe("authorizeBusinessAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setup();
  });

  it("rejects invalid business IDs before creating a Supabase client", async () => {
    await expect(
      authorizeBusinessAccess("invalid-id")
    ).rejects.toMatchObject({
      name: "BusinessAuthorizationError",
      status: 400,
    });

    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated users", async () => {
    mocks.getUser.mockResolvedValue({
      data: { user: null },
      error: { message: "Not authenticated" },
    });

    await expect(
      authorizeBusinessAccess(businessId)
    ).rejects.toMatchObject({ status: 401 });

    expect(mocks.from).not.toHaveBeenCalled();
  });

  it.each(["owner", "admin"])(
    "allows authorized %s members",
    async (role) => {
      setup(role);

      await expect(
        authorizeBusinessAccess(businessId)
      ).resolves.toMatchObject({
        businessId,
        userId,
        role,
        supabase: {
          auth: { getUser: mocks.getUser },
          from: mocks.from,
        },
      });

      expect(mocks.from).toHaveBeenCalledWith("business_members");
      expect(mocks.select).toHaveBeenCalledWith("role");
      expect(mocks.eq).toHaveBeenNthCalledWith(1, "business_id", businessId);
      expect(mocks.eq).toHaveBeenNthCalledWith(2, "user_id", userId);
    }
  );

  it("rejects agents when only admin roles are allowed", async () => {
    setup("agent");

    await expect(
      authorizeBusinessAccess(businessId)
    ).rejects.toMatchObject({ status: 403 });
  });

  it("rejects users without business membership", async () => {
    setup(null);

    await expect(
      authorizeBusinessAccess(businessId)
    ).rejects.toMatchObject({ status: 403 });
  });

  it("rejects membership lookup failures", async () => {
    mocks.maybeSingle.mockResolvedValue({
      data: null,
      error: { message: "Sensitive database details" },
    });

    await expect(
      authorizeBusinessAccess(businessId)
    ).rejects.toMatchObject({
      status: 500,
      message: "Unable to verify business permissions.",
    });
  });

  it("supports explicitly permitted roles", async () => {
    setup("agent");

    await expect(
      authorizeBusinessAccess(businessId, ["agent"])
    ).resolves.toMatchObject({
      businessId,
      userId,
      role: "agent",
    });
  });

  it("rejects an empty role allowlist", async () => {
    await expect(
      authorizeBusinessAccess(businessId, [])
    ).rejects.toMatchObject({ status: 500 });

    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it("exports the expected default admin roles", () => {
    expect(PAYMENT_ADMIN_ROLES).toEqual(["owner", "admin"]);
  });

  it("uses a safe typed authorization error", () => {
    const error = new BusinessAuthorizationError("Denied", 403);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("BusinessAuthorizationError");
    expect(error.status).toBe(403);
  });
});
