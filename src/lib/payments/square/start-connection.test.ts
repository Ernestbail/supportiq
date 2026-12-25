import { afterEach, describe, expect, it, vi } from "vitest";

import { startSquareOAuth } from "./start-connection";

const validState = "a".repeat(64);

function authorizationUrl(
  host = "connect.squareupsandbox.com",
  state = validState
) {
  const url = new URL(`https://${host}/oauth2/authorize`);
  url.searchParams.set("client_id", "sandbox-app-id");
  url.searchParams.set("state", state);
  return url.toString();
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("startSquareOAuth", () => {
  it("starts authorization for the selected business", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        connectionId: "connection-id",
        authorizationUrl: authorizationUrl(),
      })
    );

    vi.stubGlobal("fetch", fetchMock);

    const result = await startSquareOAuth("business-id");

    expect(result).toBe(authorizationUrl());
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/payment-connections",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ businessId: "business-id" }),
        cache: "no-store",
      })
    );
  });

  it("rejects an API error safely", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json(
          { error: "Only owners can connect payment accounts." },
          { status: 403 }
        )
      )
    );

    await expect(startSquareOAuth("business-id")).rejects.toThrow(
      "Only owners can connect payment accounts."
    );
  });

  it("rejects an invalid response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ connectionId: "test" }))
    );

    await expect(startSquareOAuth("business-id")).rejects.toThrow(
      "Invalid Square authorization response."
    );
  });

  it("rejects an untrusted authorization host", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          authorizationUrl: authorizationUrl("evil.example"),
        })
      )
    );

    await expect(startSquareOAuth("business-id")).rejects.toThrow(
      "Square authorization URL failed security validation."
    );
  });

  it("rejects an invalid OAuth state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          authorizationUrl: authorizationUrl(
            "connect.squareupsandbox.com",
            "invalid-state"
          ),
        })
      )
    );

    await expect(startSquareOAuth("business-id")).rejects.toThrow(
      "Square authorization URL failed security validation."
    );
  });

  it("rejects an insecure authorization URL", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          authorizationUrl:
            "http://connect.squareupsandbox.com/oauth2/authorize",
        })
      )
    );

    await expect(startSquareOAuth("business-id")).rejects.toThrow(
      "Square authorization URL failed security validation."
    );
  });
});
