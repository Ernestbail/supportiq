
/**
 * SupportIQ Agent Test Suite
 *
 * Tests individual backend tools and complete agent workflows.
 *
 * These tests use mock customer, subscription, contract, and order
 * records. They do not issue real refunds or create real support tickets.
 */

import {
  verifyCustomer,
  getSubscription,
  getContractStatus,
  processRefund,
} from "./tools";

import { runSupportAgent } from "./orchestrator";
import type { PolicySearchMatch } from "../vector/vector-search";


// This workspace ID is only a test fixture. The injected search below
// prevents automated tests from reading or writing any real tenant data.
const TEST_BUSINESS_ID = "isolated-agent-test-workspace";

async function mockKnowledgeSearch(
  question: string,
  _businessId: string
): Promise<PolicySearchMatch[]> {
  // This mock returns isolated test data and never accesses real tenant data.
  void _businessId;

  const technical =
    /application|technical|not working|troubleshoot/i.test(question);

  const refund = /refund|money back|reimbursement/i.test(question);

  const category = technical
    ? "technical"
    : refund
      ? "refund"
      : "account";

  const title = technical
    ? "Technical Troubleshooting Policy"
    : refund
      ? "Refund Policy"
      : "Identity Verification Policy";

  const content = technical
    ? "Troubleshoot the application by checking connectivity, restarting the application, and reviewing technical errors."
    : refund
      ? "Refund requests are eligible within 30 days of purchase when payment is completed and customer identity is verified."
      : "Identity verification requires the customer to confirm their account details before account support is provided.";

  return [
    {
      policyId: `test-${category}`,
      title,
      category,
      content,
      chunkIndex: 0,
      score: 1,
    },
  ];
}

// ----------------------------------
// TEST RESULTS
// ----------------------------------

let passed = 0;
let failed = 0;

/**
 * Records whether an individual test passed or failed.
 */
function check(
  name: string,
  condition: boolean,
  details?: string
) {
  if (condition) {
    passed++;
    console.log(`PASS: ${name}`);
  } else {
    failed++;
    console.log(`FAIL: ${name}`);

    if (details) {
      console.log(`  ${details}`);
    }
  }
}

// ----------------------------------
// INDIVIDUAL TOOL TESTS
// ----------------------------------

async function testTools() {
  console.log("\n========== INDIVIDUAL TOOL TESTS ==========\n");

  // Test 1: Customer verification
  const verification = await verifyCustomer("CUS-1001");

  check(
    "Customer verification succeeds",
    verification.success
  );

  // Test 2: Subscription lookup
  const subscription = await getSubscription("CUS-1001");

  check(
    "Subscription lookup succeeds",
    subscription.success && !!subscription.subscription
  );

  // Test 3: Suspended/unverified customer
  const suspended = await verifyCustomer("CUS-1002");

  check(
    "Unverified customer is rejected",
    !suspended.success
  );

  // Test 4: Unknown subscription
  const unknownSubscription = await getSubscription("CUS-9999");

  check(
    "Unknown subscription is rejected",
    !unknownSubscription.success
  );

  // Test 5: Active contract lookup
  const activeContract = await getContractStatus("CUS-1001");

  check(
    "Active customer contract is retrieved",
    activeContract.success &&
      activeContract.contract?.status === "active"
  );

  // Test 6: Unknown contract lookup
  const unknownContract = await getContractStatus("CUS-9999");

  check(
    "Unknown customer contract is rejected",
    !unknownContract.success
  );

  // Test 7: Approved refund
  const approvedRefund = await processRefund(
    "CUS-1001",
    "ORD-5001"
  );

  check(
    "Eligible refund is approved",
    approvedRefund.success && !!approvedRefund.refund
  );

  // Test 8: Expired refund
  // CUS-1001 owns ORD-5003, which is outside the 30-day window.
  const expiredRefund = await processRefund(
    "CUS-1001",
    "ORD-5003"
  );

  check(
    "Expired refund is rejected",
    !expiredRefund.success
  );

  // Test 9: Wrong customer/order
  const wrongOrder = await processRefund(
    "CUS-1001",
    "ORD-5002"
  );

  check(
    "Wrong customer cannot refund another customer's order",
    !wrongOrder.success
  );

  // ----------------------------------
  // AGENT ORCHESTRATION TESTS
  // ----------------------------------

  console.log("\n========== AGENT ORCHESTRATION TESTS ==========\n");

  // Test 10: Successful refund workflow
  const refundAgent = await runSupportAgent("I need a refund for ORD-5001", {
    businessId: TEST_BUSINESS_ID,
    searchPolicies: mockKnowledgeSearch,
  });

  check(
    "Agent approves eligible refund",
    !refundAgent.escalated &&
      refundAgent.answer.includes("ORD-5001") &&
      refundAgent.answer.includes("$29")
  );

  // Test 11: Expired refund requires human review
  const expiredAgent = await runSupportAgent("I need a refund for ORD-5003", {
    businessId: TEST_BUSINESS_ID,
    searchPolicies: mockKnowledgeSearch,
  });

  check(
    "Agent escalates expired refund",
    expiredAgent.escalated &&
      expiredAgent.answer.toLowerCase().includes("human review")
  );

  // Test 12: Unverified customer requires escalation
  const unverifiedAgent = await runSupportAgent("I need help with my account CUS-1002", {
    businessId: TEST_BUSINESS_ID,
    searchPolicies: mockKnowledgeSearch,
  });

  check(
    "Agent escalates unverified customer",
    unverifiedAgent.escalated &&
      unverifiedAgent.answer.toLowerCase().includes("human review")
  );

  // Test 13: Account support workflow
  const accountAgent = await runSupportAgent("I need help with my account", {
    businessId: TEST_BUSINESS_ID,
    searchPolicies: mockKnowledgeSearch,
  });

  check(
    "Agent retrieves account support guidance",
    !accountAgent.escalated &&
      accountAgent.answer.toLowerCase().includes("identity")
  );

  // Test 14: Technical support workflow
  const technicalAgent = await runSupportAgent("The application is not working", {
    businessId: TEST_BUSINESS_ID,
    searchPolicies: mockKnowledgeSearch,
  });

  check(
    "Agent retrieves technical support guidance",
    !technicalAgent.escalated &&
      technicalAgent.answer.toLowerCase().includes("troubleshoot")
  );

  // ----------------------------------
  // TEST SUMMARY
  // ----------------------------------

  console.log("\n========== TEST SUMMARY ==========\n");

  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);
  console.log(`Total:  ${passed + failed}`);

  if (failed > 0) {
    throw new Error(`${failed} test(s) failed.`);
  }

  console.log("\nAll tests passed successfully.");
}

// ----------------------------------
// RUN TEST SUITE
// ----------------------------------

testTools().catch((error) => {
  console.error("\nTest execution failed:", error);
  process.exitCode = 1;
});
