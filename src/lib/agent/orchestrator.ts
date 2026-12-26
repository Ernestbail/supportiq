
import { searchKnowledgeBase } from "../vector/vector-search";
import { searchBusinessKnowledge } from "../vector/search-business-knowledge";
import { searchPublishedKnowledge } from "../vector/search-published-knowledge";
import {
  generateKnowledgeAnswer,
  type AIConversationMessage,
} from "../ai/openai-client";
import { getActiveRefundPolicy } from "../knowledge/get-active-refund-policy";
import { getActiveWorkflow } from "../workflows/get-active-workflow";
import { getRefundAvailability } from "../business-settings/get-refund-availability";
import {
  verifyCustomer,
  getSubscription,
  processRefund,
  escalateToHuman,
} from "./tools";

// Support categories used to validate retrieved policy information.
type AgentEvent = string;

type PolicyCategory =
  | "refund"
  | "account"
  | "subscription"
  | "technical";

// Stores the final result of each refund checked during a conversation.
export type RefundOutcome = {
  orderId: string;
  status: "approved" | "denied" | "pending_review";
  reason: string;
  amount?: number;
  escalated: boolean;
  escalationCreated: boolean;
};

// Keeps conversation context between consecutive chat messages.
export type AgentConversationState = {
  pendingRefund: boolean;
  refundOutcomes: RefundOutcome[];
};

export type AgentResult = {
  answer: string;
  events: AgentEvent[];
  escalated: boolean;
  toolsUsed: number;
  conversationState?: AgentConversationState;
};

// Minimum relevance score required before using retrieved policy information.
// This is a provisional threshold and should be calibrated with evaluation data.
const MINIMUM_SIMILARITY_SCORE = 0.15;

/**
 * Main SupportIQ orchestration function.
 *
 * Identifies customer intent, maintains conversation context,
 * verifies customer identity, retrieves policies, runs support tools,
 * and escalates requests when necessary.
 */
export type AgentOptions = {
  /** The authenticated business workspace owning this conversation. */
  businessId: string;
  /** The persisted conversation associated with this agent run. */
  conversationId: string;
  businessName?: string;
  onEvent?: (event: string) => void;
  conversationState?: AgentConversationState;
  conversationHistory?: AIConversationMessage[];
  /** Optional isolated search implementation used by automated tests. */
  searchPolicies?: typeof searchKnowledgeBase;
  /** Optional business-document search implementation used by automated tests. */
  searchBusinessDocuments?: typeof searchBusinessKnowledge;
  searchPublishedBusinessKnowledge?: typeof searchPublishedKnowledge;
getActiveRefundPolicy?: typeof getActiveRefundPolicy;
  getActiveWorkflow?: typeof getActiveWorkflow;
  getRefundAvailability?: typeof getRefundAvailability;
  escalateToHuman?: typeof escalateToHuman;
};

export async function runSupportAgent(
  question: string,
  options: AgentOptions
): Promise<AgentResult> {
  const businessId = options.businessId.trim();

  if (!businessId) {
    throw new Error("A business workspace ID is required.");
  }
  const conversationId = options.conversationId.trim();
  if (!conversationId) {
    throw new Error("A persisted conversation ID is required.");
  }

  const onEvent = options.onEvent;
  const conversationState = options.conversationState;
  const searchPolicies = options.searchPolicies ?? searchKnowledgeBase;
  const searchBusinessDocuments = options.searchBusinessDocuments ?? searchBusinessKnowledge;

  const searchPublishedBusinessKnowledge = options.searchPublishedBusinessKnowledge ?? searchPublishedKnowledge;
  const retrieveActiveRefundPolicy =
    options.getActiveRefundPolicy ?? getActiveRefundPolicy;
  const retrieveActiveWorkflow =
    options.getActiveWorkflow ?? getActiveWorkflow;
  const retrieveRefundAvailability =
    options.getRefundAvailability ?? getRefundAvailability;
  const createEscalation = options.escalateToHuman ?? escalateToHuman;
  const events: AgentEvent[] = [];
  let toolsUsed = 0;

  // Restore existing conversation state or initialize a new session.
  let currentState: AgentConversationState =
    conversationState ?? {
      pendingRefund: false,
      refundOutcomes: [],
    };

  // Record workflow events for the activity and observability dashboards.
  const addEvent = (event: string) => {
    events.push(event);
    onEvent?.(event);
  };

  const normalizedQuestion = question.trim().toLowerCase();

  // Customer identity must come from a trusted integration, not chat text.
  const customerId = "";

  const orderMatch = question.match(/ORD-\d+/i);
  const orderId = orderMatch?.[0].toUpperCase();

  // Distinguish refund policy questions from individual refund requests.
  const mentionsRefund = /\brefunds?\b|\breturns?\b/i.test(question);

  const isRefundStatusQuestion =
    /\b(refunds?|returns?)\b.{0,30}\b(status|update)\b/i.test(question) ||
    /\b(status|update)\b.{0,30}\b(refunds?|returns?)\b/i.test(question);

    const isRefundPolicyQuestion =
  mentionsRefund &&
  !isRefundStatusQuestion &&
  (
    /^(refunds?|returns?)\s*[?.!]*$/i.test(normalizedQuestion) ||
    (
      /\b(policy|policies|polkicy|terms|rules|procedure)\b/i.test(question) ||
      /\b(offer|offers|provide|provides|accept|accepts|allow|allows)\b.{0,60}\b(refund|refunds|return|returns)\b/i.test(question) ||
      /\b(what|explain|describe|tell me|check)\b.{0,60}\b(refund|refunds|return|returns)\b/i.test(question) ||
      /\b(refund|refunds|return|returns)\b.{0,60}\b(policy|policies|polkicy|terms|rules|procedure|check|explain)\b/i.test(question) ||
      /\b(what|how)\s+should\s+(the\s+)?(assistant|agent|we|you)\b.{0,100}\b(tell|say|respond|explain|answer|handle)\b/i.test(question)
    ));

  // Recognize refund requests and follow-up order numbers.
  const isRefund =
    !isRefundPolicyQuestion &&
    !isRefundStatusQuestion &&
    (/\brefund\b|\bmoney back\b|\breturn payment\b|\breimbursement\b|\bmoney returned\b/i.test(
      question
    ) || (currentState.pendingRefund && Boolean(orderId)));


  // Handle individual refund requests before any simulated order processing.
  if (isRefund) {
    const referRefundToHuman = async (
      customerMessage: string,
      internalReason: string
    ) => {
      addEvent(internalReason);
      addEvent("Referring refund request to human support");

      toolsUsed++;
      const escalation = await createEscalation(
        businessId,
        conversationId,
        "refund_dispute",
        `${internalReason}. ${customerMessage}`
      );

      return {
        answer: escalation.success
          ? `${customerMessage} I've referred your request to human support. No refund has been approved or issued.`
          : `${customerMessage} I couldn't create a human support request. Please contact the business directly. No refund has been approved or issued.`,
        events,
        escalated: escalation.success,
        toolsUsed,
        conversationState: {
          ...currentState,
          pendingRefund: false,
        },
      };
    };

    let availabilityStatus = "error";

    try {
      const availability = await retrieveRefundAvailability(businessId);
      availabilityStatus = availability.status;
    } catch {
      availabilityStatus = "error";
    }

    if (availabilityStatus === "disabled") {
      return referRefundToHuman(
        "This business's current settings indicate that it does not offer refunds. If you believe your situation deserves an exception, human support can review your request.",
        "Business refund availability is explicitly disabled"
      );
    }

    if (availabilityStatus !== "enabled") {
      return referRefundToHuman(
        "SupportIQ doesn't have enough information to determine the refund options.",
        `Refund availability could not be confirmed (${availabilityStatus})`
      );
    }

    addEvent("Refund availability is enabled");
    addEvent("Retrieving the active business refund policy");

    let activeRefundPolicy:
      | Awaited<ReturnType<typeof retrieveActiveRefundPolicy>>
      | null = null;

    try {
      activeRefundPolicy = await retrieveActiveRefundPolicy(businessId);
    } catch {
      activeRefundPolicy = null;
    }

    if (!activeRefundPolicy || activeRefundPolicy.status !== "found") {
      const policyStatus = activeRefundPolicy?.status ?? "unavailable";

      return referRefundToHuman(
        "SupportIQ doesn't have enough information to determine the refund options.",
        `The active business refund policy could not be safely determined (${policyStatus})`
      );
    }

    const policyContent = activeRefundPolicy.policy.content;

    // Restrictive policy language requires human review; it is not an
    // automatic decision about an individual customer's circumstances.
    const restrictiveRefundPolicy =
      /\bno refunds?\b|\bnon[- ]refundable\b|\ball sales are final\b|\brefunds? (?:are|will be) not (?:allowed|accepted|available)\b/i.test(
        policyContent
      );

    if (restrictiveRefundPolicy) {
      return referRefundToHuman(
        "The active business refund policy contains restrictive terms. A human representative can review your individual circumstances.",
        `Restrictive business refund policy requires review. Policy: ${policyContent}`
      );
    }

    // A permissive policy does not establish customer identity or prove
    // that an order exists. Do not use simulated order/refund records.
    return referRefundToHuman(
      "I can't securely access customer or order records from the information provided in this chat.",
      "Customer identity verification is required before an individual refund request can be evaluated"
    );
  }

  // Distinguish questions about the business's offerings from questions
  // about an individual customer's existing subscription.
  const isBusinessOfferingQuestion =
    /\b(what|which|do you|does your business|can you|tell me about|list|show me|how much|how many)\b.{0,80}\b(services?|treatments?|products?|packages?|plans?|pricing|prices?|costs?|fees?)\b|\b(services?|treatments?|products?|packages?|plans?|pricing|prices?|costs?|fees?)\b.{0,60}\b(offer|available|provide|cost|price|pricing)\b/i.test(
      question
    );

  const isSubscription =
    !isBusinessOfferingQuestion &&
    /\bsubscription\b|\bplan\b|\bmonthly price\b|\bupgrade\b|\bdowngrade\b|\bbilling\b|\bbilled\b|\bcharged every month\b|\bmonthly charge\b/i.test(
      question
    );

  const isTechnical =
    /\btechnical\b|\bproblem\b|\bbroken\b|\berror\b|\btroubleshooting\b|\bissue\b|\bnot working\b|\bfailed\b|\bcrash(?:es|ed|ing)?\b|\bfrozen\b|\bfreezing\b/i.test(
      question
    );

  const isAccountQuestion =
    /\baccount\b|\bverify\b|\bverification\b|\bidentity\b|\baccess\b|\bsecurity\b|\blog ?in\b|\bsign ?in\b|\bpassword\b|\bforgot password\b/i.test(
      question
    );

  const requiresTrustedCustomerIdentity =
    (!isRefundPolicyQuestion && mentionsRefund) ||
    isSubscription ||
    isAccountQuestion;

  if (requiresTrustedCustomerIdentity) {
    addEvent("Customer identity is not verified by a trusted business integration");
    addEvent("Referring customer-specific request to human support");

    toolsUsed++;
    const escalation = await escalateToHuman(
      businessId,
      conversationId,
      "customer_request",
      `Customer-specific request requires trusted identity verification. Customer message: ${question}`
    );

    return {
      answer: escalation.success
        ? "I can't securely access customer account, order, subscription, or refund records from the information provided in this chat. I've referred your request to human support for verification. No account changes or refund actions were made."
        : "I can't securely access customer account, order, subscription, or refund records from the information provided in this chat. Please contact the business directly for identity verification. No account changes or refund actions were made.",
      events,
      escalated: escalation.success,
      toolsUsed,
      conversationState: currentState,
    };
  }

  const isGreeting =
    /^(hi|hello|hey|good morning|good afternoon|good evening|howdy)(\s+(there|how are you|how's it going|how are things))?[!.?,\s]*$/i.test(
      normalizedQuestion
    );

  const isAcknowledgement =
    /^(ok|okay|alright|all right|got it|understood|thanks|thank you|thank you so much|great|perfect|cool|sure)[!.?\s]*$/i.test(
      normalizedQuestion
    );

  const isHumanRequest =
    /\b(speak to|talk to|connect me to|transfer me to|let me speak to|let me talk to)\b.{0,40}\b(human|person|representative|agent|support)\b|\b(live agent|human representative|real person|human support representative)\b/i.test(
      normalizedQuestion
    );

  // Recognize requests to appeal, challenge, or dispute a refund decision.
  const isRefundAppeal =
    /\b(appeal|disagree|challenge|contest)\b/i.test(normalizedQuestion);

  try {
    addEvent("Starting agent orchestration");

    // Step 1: Handle greetings.
    if (isGreeting) {
      addEvent("Intent detected: greeting");

      return {
        answer:
        `Hello! Welcome to ${options.businessName?.trim() || "our business"}. How can I help you today?`,
        events,
        escalated: false,
        toolsUsed,
        conversationState: currentState,
      };
    }

    // Step 2: Handle acknowledgements.
    if (isAcknowledgement) {
      addEvent("Intent detected: acknowledgement");

      return {
        answer:
          "You're welcome! Is there anything else I can help you with?",
        events,
        escalated: false,
        toolsUsed,
        conversationState: currentState,
      };
    }

    // Step 3: Handle explicit requests for human support.
    if (isHumanRequest) {
      addEvent("Customer requested a human representative");
      addEvent("Creating human support escalation...");

      toolsUsed++;

      const escalation = await escalateToHuman(
        businessId,
          conversationId,
        "customer_request",
        `Customer requested human support. Request: ${question}`
      );

      if (escalation.success) {
        addEvent("Human support escalation created");
      }

      return {
        answer: escalation.success
          ? "I've successfully created a request for a human support representative to assist you."
          : "I couldn't create the human support request right now. Please try again.",
        events,
        escalated: escalation.success,
        toolsUsed,
        conversationState: currentState,
      };
    }

    // Step 4: Retrieve and explain previous refund decisions.
    const hasRefundHistory = currentState.refundOutcomes.length > 0;

    const isRefundFollowUp =
      !isRefundPolicyQuestion &&
      (
        (
          /\b(why|explain|reason|what happened|status|update)\b/i.test(
            normalizedQuestion
          ) &&
          /\b(refund|order|denied|approved|rejected)\b/i.test(
            normalizedQuestion
          )
        ) ||
        (
          isRefundAppeal &&
          (
            hasRefundHistory ||
            /\b(refund|order|decision)\b/i.test(normalizedQuestion)
          )
        )
      );

    if (isRefundFollowUp) {
      const requestedOrder = orderId;

      let matchingOutcomes = currentState.refundOutcomes;

      // If an order number is provided, retrieve that exact order's decision.
      if (requestedOrder) {
        matchingOutcomes = matchingOutcomes.filter(
          (outcome) => outcome.orderId === requestedOrder
        );
      } else if (
        isRefundAppeal ||
        /\bdenied\b|\brejected\b/i.test(normalizedQuestion)
      ) {
        // Appeal and denial questions should first look for denied refunds.
        matchingOutcomes = matchingOutcomes.filter(
          (outcome) => outcome.status === "denied"
        );

        // Preserve the ability to correct an incorrect denial assumption
        // when there is exactly one recorded refund.
        if (
          matchingOutcomes.length === 0 &&
          currentState.refundOutcomes.length === 1
        ) {
          matchingOutcomes = currentState.refundOutcomes;
        }
      } else if (/\bapproved\b/i.test(normalizedQuestion)) {
        matchingOutcomes = matchingOutcomes.filter(
          (outcome) => outcome.status === "approved"
        );

        if (
          matchingOutcomes.length === 0 &&
          currentState.refundOutcomes.length === 1
        ) {
          matchingOutcomes = currentState.refundOutcomes;
        }
      }

      if (matchingOutcomes.length === 1) {
        let outcome = matchingOutcomes[0];
// Tracks whether a new escalation succeeds during this message.
let escalationCreatedThisTurn = false;
        addEvent("Conversation memory retrieved");
        addEvent(`Previous refund decision found: ${outcome.orderId}`);

        // If a customer appeals a denied refund, create a review request
        // only when one has not already been successfully created.
        if (
          isRefundAppeal &&
          outcome.status === "denied" &&
          !outcome.escalationCreated
        ) {
          addEvent("Customer requested a refund decision review");

          toolsUsed++;

          const escalation = await escalateToHuman(
            businessId,
          conversationId,
            "refund_dispute",
            `Customer appealed the refund decision for ${outcome.orderId}. Original reason: ${outcome.reason}`
          );
escalationCreatedThisTurn = escalation.success;
          if (escalation.success) {
            addEvent("Human refund review request created");
          }

          const updatedOutcome: RefundOutcome = {
            ...outcome,
            escalated: escalation.success,
            escalationCreated: escalation.success,
          };

          currentState = {
            ...currentState,
            refundOutcomes: currentState.refundOutcomes.map((item) =>
              item.orderId === outcome.orderId ? updatedOutcome : item
            ),
          };

          outcome = updatedOutcome;
        }

        // Correct the customer when their question contradicts the recorded
        // refund decision instead of repeating an incorrect assumption.
        const askedAboutDenial =
          /\bdenied\b|\brejected\b/i.test(normalizedQuestion);

        const askedAboutApproval =
          /\bapproved\b/i.test(normalizedQuestion);

        if (
          askedAboutDenial &&
          outcome.status === "approved"
        ) {
          return {
            answer: `ORD-5001` === outcome.orderId
              ? `ORD-5001 was not denied. Our records show that your refund was approved for $${outcome.amount ?? 0} in the simulation. No money was transferred.`
              : `${outcome.orderId} was not denied. Our records show that your refund was approved for $${outcome.amount ?? 0} in the simulation. No money was transferred.`,
            events,
            escalated: false,
            toolsUsed,
            conversationState: currentState,
          };
        }

        if (
          askedAboutApproval &&
          outcome.status === "denied"
        ) {
          return {
            answer: `${outcome.orderId} was not approved. The refund request was not automatically approved. Reason: ${outcome.reason} ${
              outcome.escalationCreated
                ? "A human support review was successfully requested."
                : "A human support review request has not been successfully created."
            }`,
            events,
            escalated: false,
            toolsUsed,
            conversationState: currentState,
          };
        }

        if (outcome.status === "pending_review") {
          return {
            answer: outcome.escalationCreated
              ? `Your refund request for ${outcome.orderId} is awaiting human review. A review request has been created. No final decision has been made yet.`
              : `Your refund request for ${outcome.orderId} has not been automatically approved. No final decision has been made, and I couldn't create a human review request. Please contact support for assistance.`,
            events,
            escalated: false,
            toolsUsed,
            conversationState: currentState,
          };
        }

        // Explain the recorded decision without repeating the tool's
        // original message or duplicating the simulation disclaimer.
        if (outcome.status === "approved") {
          return {
            answer: `Your refund for ${outcome.orderId} was approved for $${outcome.amount ?? 0}. This was a simulation only; no money was transferred.`,
            events,
            escalated: false,
            toolsUsed,
            conversationState: currentState,
          };
        }

        // An appeal that already has a successful review request should
        // not create duplicate escalation tickets.
        if (isRefundAppeal) {
          return {
            answer: outcome.escalationCreated
              ? `Your refund for ${outcome.orderId} was not automatically approved. Reason: ${outcome.reason} A human review request has already been created. The review team will need to assess the decision.`
              : `Your refund for ${outcome.orderId} was not automatically approved. Reason: ${outcome.reason} I couldn't successfully create a human review request. Please try again.`,
            events,
            escalated: escalationCreatedThisTurn,
            toolsUsed,
            conversationState: currentState,
          };
        }

        return {
          answer: `Your refund for ${outcome.orderId} was not automatically approved. Reason: ${outcome.reason} ${
            outcome.escalationCreated
              ? "A human support review was successfully requested."
              : "A human support review request could not be created."
          }`,
          events,
         escalated: false,
          toolsUsed,
          conversationState: currentState,
        };
      }

      if (matchingOutcomes.length > 1) {
        return {
          answer:
            "I found multiple refund decisions. Which order number are you asking about?",
          events,
          escalated: false,
          toolsUsed,
          conversationState: currentState,
        };
      }

      return {
        answer:
          "I couldn't find a matching previous refund decision. Please provide the order number so I can check it.",
        events,
        escalated: false,
        toolsUsed,
        conversationState: currentState,
      };
    }

    // Step 5: Ask for an order number before checking a new refund.
    if (isRefund && !orderId) {
      addEvent("Intent detected: refund request");
      addEvent("Waiting for customer order number");

      return {
        answer:
          "I can help with a refund. Please provide your order number (for example, ORD-5001). No refund has been checked or processed yet.",
        events,
        escalated: false,
        toolsUsed,
        conversationState: {
          ...currentState,
          pendingRefund: true,
        },
      };
    }

    // Step 6: Answer general business questions from this workspace's
    // uploaded documents. Sensitive customer actions continue through the
    // existing verification and support workflows below.
    const isGeneralBusinessQuestion =
  !isRefundPolicyQuestion &&
  (isBusinessOfferingQuestion ||
    (!isRefund &&
      !isSubscription &&
      !isTechnical &&
      !isAccountQuestion));
    if (isGeneralBusinessQuestion) {
      addEvent("Searching published knowledge and uploaded business documents...");
      toolsUsed++;

      const [uploadedKnowledge, publishedKnowledge] = await Promise.all([
        searchBusinessDocuments(question, businessId, 5),
        searchPublishedBusinessKnowledge(question, businessId, 5),
      ]);

      const publishedMatches = publishedKnowledge.map((item) => ({
        documentId: `published:${item.versionId}`,
        title: item.title,
        content: item.content,
        chunkIndex: item.chunkIndex,
        score: item.score,
      }));

      const knowledgeResults = [...uploadedKnowledge, ...publishedMatches];

      const relevantKnowledge = knowledgeResults
        .filter((item) => item.score >= MINIMUM_SIMILARITY_SCORE)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);

      if (relevantKnowledge.length === 0) {
        addEvent("No sufficiently relevant business information found");

        return {
          answer:
            "I don't have enough verified business information to answer that confidently. Please contact the business directly for assistance.",
          events,
          escalated: false,
          toolsUsed,
          conversationState: currentState,
        };
      }

      addEvent(
        `Retrieved ${relevantKnowledge.length} relevant business knowledge chunks`
      );
      addEvent("Generating business-specific AI response...");
      toolsUsed++;

      const aiResult = await generateKnowledgeAnswer(
        question,
        relevantKnowledge,
        options.conversationHistory
      );

      addEvent(`AI response generated using ${aiResult.model}`);

      return {
        answer: aiResult.answer,
        events,
        escalated: false,
        toolsUsed,
        conversationState: currentState,
      };
    }
    // Answer refund-policy questions using this business's active Supabase policy.
if (isRefundPolicyQuestion) {
  addEvent("Retrieving active business refund policy from Supabase...");
  toolsUsed++;

  const refundPolicy = await retrieveActiveRefundPolicy(businessId);

  if (refundPolicy.status === "found") {
    addEvent(
      `Active refund policy retrieved: ${refundPolicy.policy.title}`
    );

    return {
      answer: `Our refund policy is: ${refundPolicy.policy.content}`,
      events,
      escalated: false,
      toolsUsed,
      conversationState: currentState,
    };
  }

  addEvent(
    refundPolicy.status === "ambiguous"
      ? "Multiple active refund policies found"
      : "No active refund policy found"
  );

  addEvent("Escalating refund-policy question to human support...");
  toolsUsed++;

  const escalation = await escalateToHuman(
    businessId,
          conversationId,
    "low_confidence",
    `The refund policy could not be safely determined (${refundPolicy.status}). Customer question: ${question}`
  );

  if (escalation.success) {
    addEvent("Human support escalation created");
  }

  return {
    answer: escalation.success
      ? "I couldn't safely determine the current refund policy. I've referred your question to human support for clarification."
      : "I couldn't safely determine the current refund policy, and I couldn't create a human support request. Please contact the business directly.",
    events,
    escalated: escalation.success,
    toolsUsed,
    conversationState: currentState,
  };
}

// Step 7: Verify customer identity before accessing account information.
    addEvent("Running customer verification...");

    toolsUsed++;

    const verification = await verifyCustomer(customerId);

    if (!verification.success) {
      addEvent("Customer verification failed");
      addEvent("Escalating to human support...");

      toolsUsed++;

      const escalation = await escalateToHuman(
        businessId,
          conversationId,
        "identity_verification",
        `Customer verification failed: ${verification.message}`
      );

      if (escalation.success) {
        addEvent("Human support escalation created");
      }

      return {
        answer: escalation.success
          ? `${verification.message} I cannot continue with this request until your identity is verified. Your request has been referred for human review.`
          : `${verification.message} I cannot continue with this request until your identity is verified. I couldn't create a human support request, so please try again or contact support directly.`,
        events,
        escalated: escalation.success,
        toolsUsed,
        conversationState: currentState,
      };
    }

    addEvent("Customer identity verified");
  let subscription: Awaited<ReturnType<typeof getSubscription>> | null = null;
    if (!isRefund && !isRefundPolicyQuestion) {

      // Step 8: Check the customer's subscription.
      addEvent("Checking subscription...");

      toolsUsed++;

     subscription = await getSubscription(customerId);

      if (!subscription.success || !subscription.subscription) {
        addEvent("Subscription check failed");
        addEvent("Escalating billing issue...");

        toolsUsed++;

        const escalation = await escalateToHuman(
          businessId,
          conversationId,
          "billing_issue",
          `Subscription lookup failed: ${subscription.message}`
        );

        if (escalation.success) {
          addEvent("Human support escalation created");
        }

        return {
          answer: escalation.success
            ? "I couldn't retrieve your subscription details. I've referred this issue for human review."
            : "I couldn't retrieve your subscription details, and I couldn't create a human support request. Please try again.",
          events,
          escalated: escalation.success,
          toolsUsed,
          conversationState: currentState,
        };
      }

      addEvent(
        `Subscription checked: ${subscription.subscription.plan} plan`
      );
    }


// Step 9: Retrieve the correct source of policy information.
let activeRefundPolicy:
  | Awaited<ReturnType<typeof retrieveActiveRefundPolicy>>
  | null = null;

let activeRefundWorkflow:
  | Awaited<ReturnType<typeof retrieveActiveWorkflow>>
  | null = null;

let policy: Awaited<ReturnType<typeof searchPolicies>>[number] | undefined;

if (isRefund) {
  addEvent("Retrieving active refund policy from Supabase...");
  toolsUsed++;

  activeRefundPolicy = await retrieveActiveRefundPolicy(businessId);

  addEvent(
    activeRefundPolicy.status === "found"
      ? `Active refund policy retrieved: ${activeRefundPolicy.policy.title}`
      : `Refund policy lookup result: ${activeRefundPolicy.status}`
  );

  addEvent("Retrieving business refund workflow...");
  toolsUsed++;

  activeRefundWorkflow = await retrieveActiveWorkflow(businessId, "refund");

  addEvent(
    activeRefundWorkflow.status === "found"
      ? `Active refund workflow loaded: version ${activeRefundWorkflow.workflow.versionNumber}`
      : `Refund workflow lookup result: ${activeRefundWorkflow.status}`
  );
} else {
  addEvent("Generating question embedding...");
  addEvent("Searching Qdrant knowledge base...");
  toolsUsed++;

  const policyResults = await searchPolicies(question, businessId, 3);
  policy = policyResults[0];
  const relevanceScore = policy?.score ?? 0;

  if (!policy || relevanceScore < MINIMUM_SIMILARITY_SCORE) {
    addEvent(
      `Vector similarity below threshold: ${relevanceScore.toFixed(3)}`
    );

    addEvent("Escalating low-confidence request...");
    toolsUsed++;

    const escalation = await escalateToHuman(
      businessId,
          conversationId,
      "low_confidence",
      `No sufficiently relevant support policy was found. Customer question: ${question}`
    );

    if (escalation.success) {
      addEvent("Human support escalation created");
    }

    return {
      answer: escalation.success
        ? "I couldn't find sufficiently relevant support guidance. I've referred your request to a human support representative."
        : "I couldn't find sufficiently relevant support guidance, and the human support request could not be created.",
      events,
      escalated: escalation.success,
      toolsUsed,
      conversationState: currentState,
    };
  }

  addEvent(
    `Vector policy retrieved: ${policy.policyId} (similarity: ${relevanceScore.toFixed(3)})`
  );
}

    // Step 10: Determine the support category from the customer's intent.
    const detectedCategory: PolicyCategory = isRefund
      ? "refund"
      : isSubscription
        ? "subscription"
        : isTechnical
          ? "technical"
          : "account";

    // Do not use a policy that belongs to a different support category.
    if (!isRefund && policy && policy.category !== detectedCategory) {
      addEvent(
        `Policy category mismatch: expected ${detectedCategory}, received ${policy.category}`
      );

      addEvent("Escalating uncertain policy match...");

      toolsUsed++;

      const escalation = await escalateToHuman(
        businessId,
          conversationId,
        "low_confidence",
        `Retrieved policy category did not match the detected request category. Customer question: ${question}`
      );

      if (escalation.success) {
        addEvent("Human support escalation created");
      }

      return {
        answer: escalation.success
          ? "I found support information that may not match your request. To avoid giving you incorrect guidance, I've referred this to human support."
          : "I found support information that may not match your request, and I couldn't create a human support escalation.",
        events,
        escalated: escalation.success,
        toolsUsed,
        conversationState: currentState,
      };
    }

    // Step 11: Handle refund requests using the active business policy.
    if (isRefund && orderId) {
      if (!activeRefundPolicy || activeRefundPolicy.status !== "found") {
        const policyStatus = activeRefundPolicy?.status ?? "missing";

        addEvent(`Refund policy unavailable: ${policyStatus}`);
        addEvent("Escalating refund request for human review...");
        toolsUsed++;

        const escalation = await escalateToHuman(
          businessId,
          conversationId,
          "refund_dispute",
          `Refund request for ${orderId} cannot be evaluated because the active business refund policy is ${policyStatus}.`
        );

        const reason = `The active refund policy could not be safely determined (${policyStatus}).`;
        const outcome: RefundOutcome = {
          orderId,
          status: "pending_review",
          reason,
          escalated: escalation.success,
          escalationCreated: escalation.success,
        };

        const updatedOutcomes = [
          ...currentState.refundOutcomes.filter((item) => item.orderId !== orderId),
          outcome,
        ];

        return {
          answer: escalation.success
            ? `${reason} I've referred your request for human review.`
            : `${reason} I couldn't create a human review request. Please contact the business directly.`,
          events,
          escalated: escalation.success,
          toolsUsed,
          conversationState: {
            pendingRefund: false,
            refundOutcomes: updatedOutcomes,
          },
        };
      }

      const policyContent = activeRefundPolicy.policy.content;
      // Policy wording is context for human review, not an automatic
      // customer-specific refund decision.
      if (
        /\\bno refunds?\\b|\\bnon[- ]refundable\\b|\\ball sales are final\\b|\\brefunds? (?:are|will be) not (?:allowed|accepted|available)\\b/i.test(
          policyContent
        )
      ) {
        const reason =
          "The active business refund policy contains restrictive refund terms. SupportIQ cannot make a final decision on this individual request.";

        addEvent("Refund policy contains restrictive terms");
        addEvent("Referring refund request for mandatory human review");

        toolsUsed++;
        const escalation = await escalateToHuman(
          businessId,
          conversationId,
          "refund_dispute",
          `Refund request for ${orderId}. ${reason} Active policy: ${policyContent}`
        );

        const outcome: RefundOutcome = {
          orderId,
          status: "pending_review",
          reason,
          escalated: escalation.success,
          escalationCreated: escalation.success,
        };

        return {
          answer: escalation.success
            ? `${reason} I've referred your request for human review. No refund has been approved or issued.`
            : `${reason} I couldn't create a human review request. Please contact the business directly. No refund has been approved or issued.`,
          events,
          escalated: escalation.success,
          toolsUsed,
          conversationState: {
            pendingRefund: false,
            refundOutcomes: [
              ...currentState.refundOutcomes.filter(
                (item) => item.orderId !== orderId
              ),
              outcome,
            ],
          },
        };
      }

      // A refund workflow must be valid and active before validation.
      if (!activeRefundWorkflow || activeRefundWorkflow.status !== "found") {
        const workflowStatus = activeRefundWorkflow?.status ?? "missing";
        const reason = `The business refund workflow could not be safely determined (${workflowStatus}).`;

        addEvent(reason);
        toolsUsed++;

        const escalation = await escalateToHuman(
          businessId,
          conversationId,
          "refund_dispute",
          `Refund request for ${orderId}. ${reason}`
        );

        const outcome: RefundOutcome = {
          orderId,
          status: "pending_review",
          reason,
          escalated: escalation.success,
          escalationCreated: escalation.success,
        };

        return {
          answer: escalation.success
            ? `${reason} I've referred your request for human review. No refund has been approved or issued.`
            : `${reason} I couldn't create a human review request. Please contact the business directly.`,
          events,
          escalated: escalation.success,
          toolsUsed,
          conversationState: {
            pendingRefund: false,
            refundOutcomes: [
              ...currentState.refundOutcomes.filter((item) => item.orderId !== orderId),
              outcome,
            ],
          },
        };
      }

      const refundWorkflowConfig = activeRefundWorkflow.workflow.configuration;

      // Disabled eligibility checks do not constitute a refund denial.
      // Refer the request for mandatory human review.
      if (!refundWorkflowConfig.eligibility.enabled) {
        const reason =
          "Refund eligibility checks are disabled, so SupportIQ cannot determine whether this request qualifies.";

        addEvent(reason);
        addEvent("Referring refund request for mandatory human review");

        toolsUsed++;
        const escalation = await escalateToHuman(
          businessId,
          conversationId,
          "refund_dispute",
          `Refund request for ${orderId}. ${reason}`
        );

        const outcome: RefundOutcome = {
          orderId,
          status: "pending_review",
          reason,
          escalated: escalation.success,
          escalationCreated: escalation.success,
        };

        return {
          answer: escalation.success
            ? `${reason} I've referred your request for human review. No refund has been approved or issued.`
            : `${reason} I couldn't create a human review request. Please contact the business directly. No refund has been approved or issued.`,
          events,
          escalated: escalation.success,
          toolsUsed,
          conversationState: {
            pendingRefund: false,
            refundOutcomes: [
              ...currentState.refundOutcomes.filter(
                (item) => item.orderId !== orderId
              ),
              outcome,
            ],
          },
        };
      }

      // Order validation is not refund approval. Human approval remains required.
      addEvent(`Validating order ${orderId} against the refund request...`);
      toolsUsed++;

      const refund = await processRefund(customerId, orderId, {
        requireVerifiedCustomer:
          refundWorkflowConfig.eligibility.requireVerifiedCustomer,
        requirePaidOrder:
          refundWorkflowConfig.eligibility.requirePaidOrder,
      });

      addEvent(
        refund.success && refund.refund
          ? "Order validation successful"
          : "Order validation unsuccessful"
      );

      const windowDays = refundWorkflowConfig.eligibility.windowDays;

      const outsideRefundWindow =
        refund.success &&
        refund.refund !== null &&
        windowDays !== null &&
        refund.refund.daysSincePurchase > windowDays;

      if (outsideRefundWindow) {
        const reason =
          `This order is outside the business refund window of ${windowDays} days. SupportIQ cannot make a final decision on this request.`;

        addEvent(reason);
        addEvent("Referring refund request for mandatory human review");

        toolsUsed++;
        const escalation = await escalateToHuman(
          businessId,
          conversationId,
          "refund_dispute",
          `Refund request for ${orderId}. ${reason}`
        );

        const outcome: RefundOutcome = {
          orderId,
          status: "pending_review",
          reason,
          amount: refund.refund?.amount,
          escalated: escalation.success,
          escalationCreated: escalation.success,
        };

        return {
          answer: escalation.success
            ? `${reason} I've referred your request for human review. No refund has been approved or issued.`
            : `${reason} I couldn't create a human review request. Please contact the business directly. No refund has been approved or issued.`,
          events,
          escalated: escalation.success,
          toolsUsed,
          conversationState: {
            pendingRefund: false,
            refundOutcomes: [
              ...currentState.refundOutcomes.filter(
                (item) => item.orderId !== orderId
              ),
              outcome,
            ],
          },
        };
      }

      const shouldEscalate =
        refund.success && refund.refund
          ? true
          : refundWorkflowConfig.escalation.enabled &&
            refundWorkflowConfig.escalation.onValidationFailure;

      let escalation = { success: false };

      if (shouldEscalate) {
        addEvent("Escalating refund request for human review...");
        toolsUsed++;
        escalation = await escalateToHuman(
          businessId,
          conversationId,
          "refund_dispute",
          `Refund request for ${orderId}. Active policy: ${policyContent}. Validation result: ${refund.message}. Human approval is required.`
        );
      }

      const reason =
        refund.success && refund.refund
          ? `Order validation succeeded, but the active refund policy requires human review before any approval. ${policyContent}`
          : `Order validation could not be completed: ${refund.message}`;

      const outcome: RefundOutcome = {
        orderId,
        status: "pending_review",
        reason,
        amount: refund.success && refund.refund ? refund.refund.amount : undefined,
        escalated: escalation.success,
        escalationCreated: escalation.success,
      };

      const updatedOutcomes = [
        ...currentState.refundOutcomes.filter((item) => item.orderId !== orderId),
        outcome,
      ];

      return {
        answer: escalation.success
          ? `${reason} I've referred your request for human review. No refund has been approved or issued.`
          : `${reason} I couldn't create a human review request. No refund has been approved or issued. Please contact the business directly.`,
        events,
        escalated: escalation.success,
        toolsUsed,
        conversationState: {
          pendingRefund: false,
          refundOutcomes: updatedOutcomes,
        },
      };
    }

    // Step 12: Handle subscription questions.
    if (detectedCategory === "subscription" && subscription?.subscription) {
      addEvent("Preparing subscription information");

      if (!policy) {
        throw new Error("No validated subscription policy was available.");
      }

      return {
        answer: `${policy.content} Your current subscription is ${subscription.subscription.plan} at $${subscription.subscription.monthlyPrice} per month. Current subscription status: ${subscription.subscription.status}.`,
        events,
        escalated: false,
        toolsUsed,
        conversationState: currentState,
      };
    }

    if (!policy) {
      throw new Error("No validated support policy was available.");
    }

    // Step 13: Handle technical support questions.
    if (detectedCategory === "technical") {
      addEvent("Preparing technical support guidance");

      return {
        answer: `${policy.content} To help troubleshoot, please tell me which feature is affected and describe any error message you see.`,
        events,
        escalated: false,
        toolsUsed,
        conversationState: currentState,
      };
    }

    // Step 14: Handle account questions.
    if (detectedCategory === "account") {
      addEvent("Preparing account support guidance");

      return {
        answer: `${policy.content} Your demo account verification status is confirmed.`,
        events,
        escalated: false,
        toolsUsed,
        conversationState: currentState,
      };
    }

    // Safe fallback when no supported response category is available.
    addEvent("No supported response category found");

    return {
      answer:
        "I understand. Could you explain a little more about what you need help with?",
      events,
      escalated: false,
      toolsUsed,
      conversationState: currentState,
    };
  } catch (error) {
    const details = error as {
      status?: number;
      statusText?: string;
      url?: string;
      data?: unknown;
    };

    console.error("SupportIQ agent error:", {
      name: error instanceof Error ? error.name : "UnknownError",
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      status: details.status,
      statusText: details.statusText,
      url: details.url,
      data: details.data,
    });

    addEvent("Agent encountered an unexpected error");
    addEvent("Using safe fallback response");

    return {
      answer:
        "I'm sorry, but I encountered a problem while handling your request. No further action was taken. Please try again or contact human support.",
      events,
      escalated: false,
      toolsUsed,
      conversationState: currentState,
    };
  }
}
