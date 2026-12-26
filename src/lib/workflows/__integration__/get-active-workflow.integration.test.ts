import { describe, expect, it } from "vitest";
import { getActiveWorkflow } from "../get-active-workflow";

const businessId = "e4605bed-3911-4adc-a1b5-5be30011beef";

describe("Supabase workflow integration", () => {
  it("retrieves the active Face Doctress refund workflow", async () => {
    const result = await getActiveWorkflow(businessId, "refund");

    expect(result.status).toBe("found");

    if (result.status !== "found") {
      throw new Error(`Expected active workflow, received: ${result.status}`);
    }

    expect(result.workflow.workflowType).toBe("refund");
    expect(result.workflow.versionNumber).toBe(1);
    expect(result.workflow.configuration.approval.mode).toBe("human_required");
    expect(result.workflow.configuration.execution.mode).toBe("manual_only");
    expect(result.workflow.configuration.eligibility.enabled).toBe(false);
  });
});
