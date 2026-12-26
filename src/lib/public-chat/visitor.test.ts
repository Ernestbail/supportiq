import { afterEach, describe, expect, it, vi } from "vitest";

import { getPublicChatVisitorIdentifier } from "./visitor";

describe("public chat visitor identification", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses a shared identifier during local development", () => {
    vi.stubEnv("NODE_ENV", "development");

    const request = new Request("http://localhost:3000");

    expect(
      getPublicChatVisitorIdentifier(request)
    ).toBe("local-development");
  });

  it("accepts a valid IPv4 address on Vercel", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");

    const request = new Request("https://supportiq.com", {
      headers: {
        "x-forwarded-for": "203.0.113.10",
      },
    });

    expect(
      getPublicChatVisitorIdentifier(request)
    ).toBe("203.0.113.10");
  });

  it("accepts a valid IPv6 address on Vercel", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");

    const request = new Request("https://supportiq.com", {
      headers: {
        "x-forwarded-for": "2001:db8::1",
      },
    });

    expect(
      getPublicChatVisitorIdentifier(request)
    ).toBe("2001:db8::1");
  });

  it("rejects missing visitor IP headers", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");

    const request = new Request("https://supportiq.com");

    expect(() =>
      getPublicChatVisitorIdentifier(request)
    ).toThrow("Trusted visitor IP is unavailable.");
  });

  it("rejects proxy chains and invalid addresses", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");

    const chainedRequest = new Request("https://supportiq.com", {
      headers: {
        "x-forwarded-for": "203.0.113.10, 198.51.100.5",
      },
    });

    const invalidRequest = new Request("https://supportiq.com", {
      headers: {
        "x-forwarded-for": "not-an-ip",
      },
    });

    expect(() =>
      getPublicChatVisitorIdentifier(chainedRequest)
    ).toThrow("Invalid trusted visitor IP.");

    expect(() =>
      getPublicChatVisitorIdentifier(invalidRequest)
    ).toThrow("Invalid trusted visitor IP.");
  });

  it("rejects unsupported production hosting", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "");

    const request = new Request("https://supportiq.com", {
      headers: {
        "x-forwarded-for": "203.0.113.10",
      },
    });

    expect(() =>
      getPublicChatVisitorIdentifier(request)
    ).toThrow("No trusted visitor IP provider is configured.");
  });
});