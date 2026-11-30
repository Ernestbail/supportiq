
import { classifyCustomerIntent } from "./openai-client";

interface TestCase {
  name: string;
  message: string;
  expectedIntent: string;
  expectedOrderId?: string;
}

/**
 * These test cases check whether the AI correctly identifies
 * common customer-support requests.
 */
const testCases: TestCase[] = [
  {
    name: "Refund request",
    message: "I need a refund for order ORD-5001.",
    expectedIntent: "refund",
    expectedOrderId: "ORD-5001",
  },
  {
    name: "Subscription question",
    message: "Why was my subscription charged this month?",
    expectedIntent: "subscription",
  },
  {
    name: "Technical support request",
    message: "My application keeps crashing whenever I open it.",
    expectedIntent: "technical",
  },
  {
    name: "Human support request",
    message: "I want to speak to a human support representative.",
    expectedIntent: "human_support",
  },
];

async function runTests(): Promise<void> {
  let passed = 0;
  let failed = 0;

  console.log("\nSupportIQ AI Classification and Telemetry Tests");
  console.log("================================================\n");

  for (const testCase of testCases) {
    console.log(`Testing: ${testCase.name}`);

    try {
      const result = await classifyCustomerIntent(testCase.message);

      // Classification is now nested inside the returned result.
      const classification = result.classification;

      const intentMatches =
        classification.intent === testCase.expectedIntent;

      const orderIdMatches =
        testCase.expectedOrderId === undefined ||
        classification.orderId === testCase.expectedOrderId;

      // Check that the API returned usable telemetry values.
      const telemetryIsValid =
        typeof result.model === "string" &&
        result.model.length > 0 &&
        Number.isFinite(result.latencyMs) &&
        result.latencyMs >= 0 &&
        Number.isFinite(result.usage.inputTokens) &&
        Number.isFinite(result.usage.outputTokens) &&
        Number.isFinite(result.usage.totalTokens);

      if (intentMatches && orderIdMatches && telemetryIsValid) {
        passed++;
        console.log("PASS");
      } else {
        failed++;
        console.log("FAIL");

        if (!intentMatches) {
          console.log(`Expected intent: ${testCase.expectedIntent}`);
          console.log(`Received intent: ${classification.intent}`);
        }

        if (!orderIdMatches && testCase.expectedOrderId) {
          console.log(`Expected order: ${testCase.expectedOrderId}`);
          console.log(`Received order: ${classification.orderId}`);
        }

        if (!telemetryIsValid) {
          console.log("Telemetry validation failed.");
        }
      }

      console.log(`Confidence: ${classification.confidence}`);
      console.log(
        `Needs clarification: ${classification.needsClarification}`
      );
      console.log(`Model: ${result.model}`);
      console.log(`Latency: ${result.latencyMs} ms`);
      console.log(`Input tokens: ${result.usage.inputTokens}`);
      console.log(`Output tokens: ${result.usage.outputTokens}`);
      console.log(`Total tokens: ${result.usage.totalTokens}\n`);
    } catch (error) {
      failed++;

      console.error(
        "ERROR:",
        error instanceof Error ? error.message : error
      );

      console.log();
    }
  }

  console.log("================================================");
  console.log(`Results: ${passed} passed, ${failed} failed`);
  console.log("================================================\n");

  if (failed > 0) {
    process.exitCode = 1;
  }
}

runTests().catch((error: unknown) => {
  console.error("Test execution failed:", error);
  process.exitCode = 1;
});
