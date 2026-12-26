import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(),
}));

import { createAdminClient } from "@/lib/supabase/admin";
import { getRefundAvailability } from "./get-refund-availability";

const BUSINESS_ID = "123e4567-e89b-42d3-a456-426614174000";

function mockSupabase(result: {
  data: { refunds_enabled: boolean } | null;
  error: { message: string } | null;
}) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue(result),
  };

  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);

  vi.mocked(createAdminClient).mockReturnValue({
    from: vi.fn().mockReturnValue(query),
  } as never);

  return query;
}

describe("getRefundAvailability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns enabled when the business explicitly offers refunds", async () => {
    mockSupabase({
      data: { refunds_enabled: true },
      error: null,
    });

    await expect(getRefundAvailability(BUSINESS_ID)).resolves.toEqual({
      status: "enabled",
    });
  });

  it("returns disabled when the business explicitly disables refunds", async () => {
    mockSupabase({
      data: { refunds_enabled: false },
      error: null,
    });

    await expect(getRefundAvailability(BUSINESS_ID)).resolves.toEqual({
      status: "disabled",
    });
  });

  it("returns missing when no settings record exists", async () => {
    mockSupabase({
      data: null,
      error: null,
    });

    await expect(getRefundAvailability(BUSINESS_ID)).resolves.toEqual({
      status: "missing",
    });
  });

  it("returns missing when the setting is not a boolean", async () => {
    mockSupabase({
      data: { refunds_enabled: null as never },
      error: null,
    });

    await expect(getRefundAvailability(BUSINESS_ID)).resolves.toEqual({
      status: "missing",
    });
  });

  it("returns invalid for an invalid business ID without querying the database", async () => {
    await expect(getRefundAvailability("invalid-id")).resolves.toEqual({
      status: "invalid",
    });

    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("throws when the database query fails", async () => {
    mockSupabase({
      data: null,
      error: { message: "Database unavailable" },
    });

    await expect(getRefundAvailability(BUSINESS_ID)).rejects.toThrow(
      "Could not retrieve business refund availability: Database unavailable"
    );
  });

  it("scopes the settings query to the requested business ID", async () => {
    const query = mockSupabase({
      data: { refunds_enabled: true },
      error: null,
    });

    await getRefundAvailability(BUSINESS_ID);

    expect(createAdminClient).toHaveBeenCalled();
    expect(query.eq).toHaveBeenCalledWith("business_id", BUSINESS_ID);
  });
});
