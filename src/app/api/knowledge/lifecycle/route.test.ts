import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  maybeSingle: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: mocks.getUser },
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: mocks.maybeSingle,
          }),
        }),
      }),
    }),
    rpc: mocks.rpc,
  })),
}));

import { POST } from "./route";

const businessId = "11111111-1111-4111-8111-111111111111";
const versionId = "22222222-2222-4222-8222-222222222222";

function request(body: unknown) {
  return new NextRequest("http://localhost/api/knowledge/lifecycle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const validBody = {
  businessId,
  versionId,
  action: "submit",
};

describe("Knowledge lifecycle API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    mocks.maybeSingle.mockResolvedValue({
      data: { role: "owner" },
      error: null,
    });
    mocks.rpc.mockResolvedValue({ data: versionId, error: null });
  });

  it("rejects unauthenticated requests", async () => {
    mocks.getUser.mockResolvedValue({
      data: { user: null },
      error: null,
    });

    const response = await POST(request(validBody));

    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects invalid business and version IDs", async () => {
    const response = await POST(
      request({ ...validBody, businessId: "invalid-id" }),
    );

    expect(response.status).toBe(400);
    expect(mocks.maybeSingle).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("allows an agent to submit a draft for review", async () => {
    mocks.maybeSingle.mockResolvedValue({
      data: { role: "agent" },
      error: null,
    });

    const response = await POST(request(validBody));

    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "submit_business_knowledge_for_review",
      { p_version_id: versionId },
    );
  });

  it("prevents an agent from approving a version", async () => {
    mocks.maybeSingle.mockResolvedValue({
      data: { role: "agent" },
      error: null,
    });

    const response = await POST(
      request({ ...validBody, action: "approve" }),
    );

    expect(response.status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("allows an owner to publish a version", async () => {
    const response = await POST(
      request({ ...validBody, action: "publish" }),
    );

    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "publish_business_knowledge_version",
      { p_version_id: versionId },
    );
  });

  it("rejects empty draft content", async () => {
    const response = await POST(
      request({ ...validBody, action: "edit", content: "   " }),
    );

    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
