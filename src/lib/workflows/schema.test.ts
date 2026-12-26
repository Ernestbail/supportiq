import { describe, expect, it } from "vitest";
import { workflowConfigurationSchema } from "./schema";

const validConfiguration = {
  schemaVersion: 1,
  eligibility: {
    enabled: true,
    windowDays: 30,
    requirePaidOrder: true,
    requireVerifiedCustomer: true,
  },
  approval: {
    mode: "human_required",
  },
  execution: {
    mode: "manual_only",
  },
  escalation: {
    enabled: true,
    onIneligibleRequest: true,
    onValidationFailure: true,
    onCustomerRequest: true,
  },
};

describe("workflow configuration schema", () => {
  it("accepts a valid configuration", () => {
    expect(
      workflowConfigurationSchema.safeParse(validConfiguration).success
    ).toBe(true);
  });

  it("rejects automatic approval", () => {
    const invalid = {
      ...validConfiguration,
      approval: { mode: "automatic" },
    };

    expect(
      workflowConfigurationSchema.safeParse(invalid).success
    ).toBe(false);
  });

  it("rejects unknown configuration fields", () => {
    const invalid = {
      ...validConfiguration,
      unexpected: true,
    };

    expect(
      workflowConfigurationSchema.safeParse(invalid).success
    ).toBe(false);
  });
});
