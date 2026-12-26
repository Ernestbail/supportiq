import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  maybeSingle: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: mocks.getUser },
    from: mocks.from,
  })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({ rpc: mocks.rpc })),
}));

import { PATCH } from "./route";

const businessId = "11111111-1111-4111-8111-111111111111";
const escalationId = "22222222-2222-4222-8222-222222222222";
const actorId = "33333333-3333-4333-8333-333333333333";
const targetId = "44444444-4444-4444-8444-444444444444";

const escalation = {
  id: escalationId,
  conversation_id: "55555555-5555-4555-8555-555555555555",
  status: "assigned",
  assigned_to: actorId,
};

function makeRequest(body: unknown, options: { origin?: string; raw?: string } = {}) {
  return new Request("http://localhost/api/escalations", {
    method: "PATCH",
    headers: {
      ...(options.origin === undefined ? { origin: "http://localhost" } : { origin: options.origin }),
      "content-type": "application/json",
    },
    body: options.raw ?? JSON.stringify(body),
  });
}

function setup(role = "owner", targetRole = "agent") {
  const membershipQuery = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: mocks.maybeSingle,
  };

  mocks.from.mockImplementation((table: string) => {
    if (table !== "business_members") {
      throw new Error(`Unexpected table: ${table}`);
    }
    return membershipQuery;
  });

  mocks.maybeSingle
    .mockResolvedValueOnce({ data: { role }, error: null })
    .mockResolvedValue({ data: { role: targetRole }, error: null });

  mocks.getUser.mockResolvedValue({
    data: { user: { id: actorId } },
    error: null,
  });

  mocks.rpc.mockResolvedValue({
    data: [escalation],
    error: null,
  });

  return { membershipQuery };
}

function payload(overrides: Record<string, unknown> = {}) {
  return {
    businessId,
    escalationId,
    action: "assign",
    ...overrides,
  };
}

describe("Escalations API PATCH", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects requests without an Origin header", async () => {
    setup();
    const response = await PATCH(
      makeRequest(payload(), { origin: "" }),
    );
    expect(response.status).toBe(403);
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it("rejects requests from another origin", async () => {
    setup();
    const response = await PATCH(
      makeRequest(payload(), { origin: "https://attacker.example" }),
    );
    expect(response.status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated requests", async () => {
    setup();
    mocks.getUser.mockResolvedValue({
      data: { user: null },
      error: null,
    });

    const response = await PATCH(makeRequest(payload()));
    expect(response.status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON", async () => {
    setup();
    const response = await PATCH(
      makeRequest({}, { raw: "{invalid" }),
    );
    expect(response.status).toBe(400);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it.each([null, [], "text", 42])(
    "rejects a non-object request body: %s",
    async (body) => {
      setup();
      const response = await PATCH(makeRequest(body));
      expect(response.status).toBe(400);
      expect(mocks.from).not.toHaveBeenCalled();
    },
  );

  it("rejects invalid business or escalation IDs", async () => {
    setup();
    const response = await PATCH(
      makeRequest(payload({ businessId: "invalid" })),
    );
    expect(response.status).toBe(400);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("rejects unsupported actions", async () => {
    setup();
    const response = await PATCH(
      makeRequest(payload({ action: "take_over" })),
    );
    expect(response.status).toBe(400);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("rejects non-string assignee values", async () => {
    setup();
    const response = await PATCH(
      makeRequest(payload({ assignedTo: { id: targetId } })),
    );
    expect(response.status).toBe(400);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("rejects users without an authorized business role", async () => {
    setup("viewer");
    mocks.maybeSingle.mockReset().mockResolvedValueOnce({
      data: { role: "viewer" },
      error: null,
    });

    const response = await PATCH(makeRequest(payload()));
    expect(response.status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("allows an agent to assign an escalation to themselves", async () => {
    setup("agent");
    const response = await PATCH(makeRequest(payload()));

    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "manage_support_escalation",
      {
        p_business_id: businessId,
        p_escalation_id: escalationId,
        p_action: "assign",
        p_changed_by: actorId,
        p_assigned_to: actorId,
      },
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects an agent assigning an escalation to another staff member", async () => {
    setup("agent");
    const response = await PATCH(
      makeRequest(payload({ assignedTo: targetId })),
    );

    expect(response.status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each(["owner", "admin"])(
    "allows an %s to assign an escalation to another authorized staff member",
    async (role) => {
      setup(role);
      const response = await PATCH(
        makeRequest(payload({ assignedTo: targetId })),
      );

      expect(response.status).toBe(200);
      expect(mocks.rpc).toHaveBeenCalledWith(
        "manage_support_escalation",
        expect.objectContaining({
          p_changed_by: actorId,
          p_assigned_to: targetId,
        }),
      );
    },
  );

  it("rejects an assignee who is not a member of the business", async () => {
    setup("owner");
    mocks.maybeSingle
      .mockReset()
      .mockResolvedValueOnce({ data: { role: "owner" }, error: null })
      .mockResolvedValueOnce({ data: null, error: null });

    const response = await PATCH(
      makeRequest(payload({ assignedTo: targetId })),
    );

    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("does not accept a client-supplied audit actor", async () => {
    setup("owner");
    const response = await PATCH(
      makeRequest(payload({ changedBy: targetId })),
    );

    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "manage_support_escalation",
      expect.objectContaining({ p_changed_by: actorId }),
    );
  });

  it("resolves an escalation without specifying an assignee", async () => {
    setup("agent");
    const response = await PATCH(
      makeRequest(payload({ action: "resolve" })),
    );

    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "manage_support_escalation",
      expect.objectContaining({
        p_action: "resolve",
        p_changed_by: actorId,
        p_assigned_to: null,
      }),
    );
  });

  it("rejects an assignee supplied for resolution", async () => {
    setup("owner");
    const response = await PATCH(
      makeRequest(payload({ action: "resolve", assignedTo: targetId })),
    );

    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("maps database authorization errors to 403 without exposing details", async () => {
    setup("agent");
    mocks.rpc.mockResolvedValue({
      data: null,
      error: {
        code: "P0001",
        message: "Only owners and admins can assign another staff member.",
      },
    });

    const response = await PATCH(
      makeRequest(payload()),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "You do not have permission to perform this action.",
    });
  });

  it("maps ownership conflicts to 409", async () => {
    setup("owner");
    mocks.rpc.mockResolvedValue({
      data: null,
      error: {
        code: "P0001",
        message: "Conversation already belongs to another staff member; use reassignment.",
      },
    });

    const response = await PATCH(
      makeRequest(payload()),
    );

    expect(response.status).toBe(409);
  });

  it("returns a safe server error for unexpected RPC failures", async () => {
    setup("owner");
    mocks.rpc.mockResolvedValue({
      data: null,
      error: {
        code: "DATABASE_ERROR",
        message: "Sensitive internal database details",
      },
    });

    const response = await PATCH(makeRequest(payload()));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Unable to update the escalation.",
    });
  });

  it("returns 409 when the escalation is no longer active", async () => {
    setup("owner");
    mocks.rpc.mockResolvedValue({ data: [], error: null });

    const response = await PATCH(makeRequest(payload()));

    expect(response.status).toBe(409);
  });
});
