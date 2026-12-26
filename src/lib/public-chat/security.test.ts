import { describe, expect, it } from "vitest";

import {
  createPublicSessionToken,
  hashPublicSessionToken,
  hashRateLimitIdentifier,
  isAllowedPublicChatOrigin,
} from "./security";

describe("public chat security", () => {
  it("generates unique 64-character session tokens", () => {
    const first = createPublicSessionToken();
    const second = createPublicSessionToken();

    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(second).not.toBe(first);
  });

  it("hashes session tokens consistently", () => {
    const token = createPublicSessionToken();

    expect(hashPublicSessionToken(token)).toBe(
      hashPublicSessionToken(token)
    );
    expect(hashPublicSessionToken(token)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashPublicSessionToken(token)).not.toBe(token);
  });

  it("creates business-scoped rate-limit identifiers", () => {
    const first = hashRateLimitIdentifier(
      "business-a",
      "visitor-1",
      "test-secret"
    );

    const second = hashRateLimitIdentifier(
      "business-b",
      "visitor-1",
      "test-secret"
    );

    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).not.toBe(second);
  });

  it("rejects incomplete rate-limit inputs", () => {
    expect(() =>
      hashRateLimitIdentifier("", "visitor", "secret")
    ).toThrow();

    expect(() =>
      hashRateLimitIdentifier("business", "visitor", "")
    ).toThrow();
  });

  it("allows an exact configured origin", () => {
    expect(
      isAllowedPublicChatOrigin(
        "https://example.com",
        ["https://example.com"]
      )
    ).toBe(true);
  });

  it("rejects unconfigured and malformed origins", () => {
    expect(
      isAllowedPublicChatOrigin(
        "https://attacker.com",
        ["https://example.com"]
      )
    ).toBe(false);

    expect(
      isAllowedPublicChatOrigin(
        "null",
        ["https://example.com"]
      )
    ).toBe(false);

    expect(
      isAllowedPublicChatOrigin(
        "https://example.com/path",
        ["https://example.com"]
      )
    ).toBe(false);
  });
});