import { describe, expect, it } from "vitest";
import { formatAccountLabel } from "./format-account-label";

describe("formatAccountLabel", () => {
  it("masks the account identifier and shows the last four characters", () => {
    expect(formatAccountLabel("square-account-1234")).toBe(
      "Account •••• 1234"
    );
  });

  it("returns a generic label for short identifiers", () => {
    expect(formatAccountLabel("abc")).toBe("Connected account");
  });

  it("handles a null identifier", () => {
    expect(formatAccountLabel(null)).toBe("Account pending");
  });

  it("handles an identifier containing exactly four characters", () => {
    expect(formatAccountLabel("1234")).toBe("Account •••• 1234");
  });
});
