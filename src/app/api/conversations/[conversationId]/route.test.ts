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
  createAdminClient: vi.fn(() => ({
    rpc: mocks.rpc,
  })),
}));

import { PATCH } from "./route";

const businessId = "11111111-1111-4111-8111-111111111111";
const conversationId = "22222222-2222-4222-8222-222222222222";
const actorId = "33333333-3333-4333-8333-333333333333";
const targetId = "44444444-4444-4444-8444-444444444444";

const ownership = {
  conversation_id: conversationId,
  handling_mode: "human",
  assigned_to: actorId,
  ownership_event_id: "55555555-5555-4555-8555-555555555555",
};

function makeRequest(body: unknown, id = businessId) {
  return new Request(
    `http://localhost/api/conversations/${conversationId}?businessId=${id}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }
  );
}

function setup(role = "owner") {
  const membershipQuery = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: mocks.maybeSingle,
  };

  mocks.from.mockImplementation((table: string) => {
    if (table === "business_members") return membershipQuery;
    throw new Error(`Unexpected table: ${table}`);
  });

  mocks.maybeSingle.mockResolvedValue({
    data: { role },
    error: null,
  });

  mocks.rpc.mockResolvedValue({
    data: [ownership],
    error: null,
  });

  return { membershipQuery };
}

function context(id = conversationId) {
  return { params: Promise.resolve({ conversationId: id }) };
}

describe("Conversation ownership PATCH API", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.getUser.mockResolvedValue({
      data: { user: { id: actorId } },
      error: null,
    });
  });

  it("rejects unauthenticated requests", async () => {
    setup();

    mocks.getUser.mockResolvedValue({
      data: { user: null },
      error: null,
    });

    const response = await PATCH(
      makeRequest({ action: "take_over" }),
      context()
    );

    expect(response.status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects invalid conversation and business IDs", async () => {
    setup();

    const response = await PATCH(
      makeRequest({ action: "take_over" }, "invalid"),
      context()
    );

    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects invalid JSON", async () => {
    setup();

    const request = new Request(
      `http://localhost/api/conversations/${conversationId}?businessId=${businessId}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: "{invalid",
      }
    );

    const response = await PATCH(request, context());

    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects unsupported actions", async () => {
    setup();

    const response = await PATCH(
      makeRequest({ action: "delete" }),
      context()
    );

    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects users without authorized business membership", async () => {
    setup();

    mocks.maybeSingle.mockResolvedValue({
      data: null,
      error: null,
    });

    const response = await PATCH(
      makeRequest({ action: "take_over" }),
      context()
    );

    expect(response.status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("returns a safe error when membership verification fails", async () => {
    setup();

    mocks.maybeSingle.mockResolvedValue({
      data: null,
      error: { code: "DATABASE_ERROR" },
    });

    const response = await PATCH(
      makeRequest({ action: "take_over" }),
      context()
    );

    expect(response.status).toBe(500);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("allows an agent to take over a conversation", async () => {
    setup("agent");

    const response = await PATCH(
      makeRequest({ action: "take_over" }),
      context()
    );

    expect(response.status).toBe(200);
    expect((await response.json()).ownership).toEqual(ownership);

    expect(mocks.rpc).toHaveBeenCalledWith(
      "manage_conversation_ownership",
      {
        p_business_id: businessId,
        p_conversation_id: conversationId,
        p_action: "take_over",
        p_changed_by: actorId,
        p_assigned_to: null,
      }
    );
  });

  it("defaults assign to the authenticated staff member", async () => {
    setup("agent");

    const response = await PATCH(
      makeRequest({ action: "assign" }),
      context()
    );

    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "manage_conversation_ownership",
      expect.objectContaining({
        p_action: "assign",
        p_changed_by: actorId,
        p_assigned_to: actorId,
      })
    );
  });

  it("allows an owner to assign another staff member", async () => {
    setup("owner");

    const response = await PATCH(
      makeRequest({ action: "assign", assignedTo: targetId }),
      context()
    );

    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "manage_conversation_ownership",
      expect.objectContaining({
        p_action: "assign",
        p_changed_by: actorId,
        p_assigned_to: targetId,
      })
    );
  });

  it("prevents an agent from assigning another staff member", async () => {
    setup("agent");

    const response = await PATCH(
      makeRequest({ action: "assign", assignedTo: targetId }),
      context()
    );

    expect(response.status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("requires owner or admin for reassignment", async () => {
    setup("agent");

    const response = await PATCH(
      makeRequest({ action: "reassign", assignedTo: targetId }),
      context()
    );

    expect(response.status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("allows an owner to reassign a conversation", async () => {
    setup("owner");

    const response = await PATCH(
      makeRequest({ action: "reassign", assignedTo: targetId }),
      context()
    );

    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "manage_conversation_ownership",
      expect.objectContaining({
        p_action: "reassign",
        p_changed_by: actorId,
        p_assigned_to: targetId,
      })
    );
  });

  it("requires a target for reassignment", async () => {
    setup("owner");

    const response = await PATCH(
      makeRequest({ action: "reassign" }),
      context()
    );

    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("does not accept an assignee for take_over or return_to_ai", async () => {
    setup("owner");

    for (const action of ["take_over", "return_to_ai"]) {
      const response = await PATCH(
        makeRequest({ action, assignedTo: targetId }),
        context()
      );

      expect(response.status).toBe(400);
    }

    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("returns a conversation to AI without an assignee", async () => {
    setup("agent");

    const response = await PATCH(
      makeRequest({ action: "return_to_ai" }),
      context()
    );

    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "manage_conversation_ownership",
      expect.objectContaining({
        p_action: "return_to_ai",
        p_changed_by: actorId,
        p_assigned_to: null,
      })
    );
  });

  it("always derives the acting user from the authenticated session", async () => {
    setup("owner");

    const response = await PATCH(
      makeRequest({
        action: "assign",
        changedBy: targetId,
      }),
      context()
    );

    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "manage_conversation_ownership",
      expect.objectContaining({
        p_changed_by: actorId,
      })
    );
  });

  it("maps ownership conflicts to HTTP 409 without exposing database details", async () => {
    setup();

    mocks.rpc.mockResolvedValue({
      data: null,
      error: {
        code: "P0001",
        message: "Private database detail",
      },
    });

    const response = await PATCH(
      makeRequest({ action: "take_over" }),
      context()
    );

    expect(response.status).toBe(409);

    const body = await response.json();
    expect(JSON.stringify(body)).not.toContain("Private database detail");
  });

  it("returns a safe error for unexpected RPC failures", async () => {
    setup();

    mocks.rpc.mockResolvedValue({
      data: null,
      error: {
        code: "DATABASE_ERROR",
        message: "Private database detail",
      },
    });

    const response = await PATCH(
      makeRequest({ action: "take_over" }),
      context()
    );

    expect(response.status).toBe(500);

    const body = await response.json();
    expect(JSON.stringify(body)).not.toContain("Private database detail");
  });

  it("sets private no-store caching on successful responses", async () => {
    setup();

    const response = await PATCH(
      makeRequest({ action: "take_over" }),
      context()
    );

    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});
