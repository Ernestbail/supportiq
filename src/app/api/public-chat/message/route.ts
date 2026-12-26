
import { createAdminClient } from "@/lib/supabase/admin";
import { runSupportAgent, type AgentConversationState } from "@/lib/agent/orchestrator";
import { validatePublicChatSession } from "@/lib/public-chat/session";
import { getPublicChatVisitorIdentifier } from "@/lib/public-chat/visitor";
import { isAllowedPublicChatOrigin } from "@/lib/public-chat/security";
import { checkPublicChatRateLimit } from "@/lib/public-chat/rate-limit";
import {
  advancePublicHandoff,
  startPublicHandoff,
  HUMAN_REQUEST_PATTERN,
  type PublicHandoffState,
  type PublicHandoffContact,
} from "@/lib/public-chat/handoff";
import { escalateToHuman } from "@/lib/agent/tools";



const MAX_MESSAGE_LENGTH = 4000;

function readStoredState(value: unknown): AgentConversationState {
  const fallback: AgentConversationState = {
    pendingRefund: false,
    refundOutcomes: [],
  };

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return fallback;
  }

  const state = value as Record<string, unknown>;
  const outcomes = Array.isArray(state.refundOutcomes)
    ? state.refundOutcomes
    : [];

  return {
    pendingRefund: state.pendingRefund === true,
    refundOutcomes: outcomes.filter((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return false;
      }

      const outcome = item as Record<string, unknown>;

      return (
        typeof outcome.orderId === "string" &&
        ["approved", "denied", "pending_review"].includes(String(outcome.status)) &&
        typeof outcome.reason === "string" &&
        typeof outcome.escalated === "boolean" &&
        typeof outcome.escalationCreated === "boolean"
      );
    }) as AgentConversationState["refundOutcomes"],
  };
}

function readPublicHandoffState(value: unknown): PublicHandoffState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const state = value as Record<string, unknown>;
  const validStatuses = [
    "awaiting_name",
    "awaiting_email",
    "awaiting_phone",
    "ready",
    "declined",
    "completed",
  ];

  if (
    typeof state.status !== "string" ||
    !validStatuses.includes(state.status) ||
    typeof state.requestedAt !== "string" ||
    !Number.isFinite(Date.parse(state.requestedAt))
  ) {
    return null;
  }

  return {
    status: state.status as PublicHandoffState["status"],
    requestedAt: state.requestedAt,
    nameDeclined: state.nameDeclined === true,
    emailDeclined: state.emailDeclined === true,
  };
}

function readPublicHandoffContact(conversation: {
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
}): PublicHandoffContact {
  return {
    customerName: conversation.customer_name,
    customerEmail: conversation.customer_email,
    customerPhone: conversation.customer_phone,
  };
}

function corsHeaders(origin: string) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin",
  };
}

function validSlug(value: string | null): value is string {
  return !!value &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) &&
    value.length >= 3 &&
    value.length <= 60;
}

async function getAuthorizedBusiness(slug: string, origin: string) {
  const admin = createAdminClient();

  const { data: business, error: businessError } = await admin
    .from("businesses")
    .select("id, name")
    .eq("slug", slug)
    .maybeSingle();

  if (businessError || !business) {
    return null;
  }

  const { data: settings, error: settingsError } = await admin
    .from("business_settings")
    .select(
      "public_chat_enabled, allowed_origins, require_contact_for_handoff, contact_phone_optional"
    )
    .eq("business_id", business.id)
    .maybeSingle();

  if (
    settingsError ||
    !settings?.public_chat_enabled ||
    !isAllowedPublicChatOrigin(origin, settings.allowed_origins ?? [])
  ) {
    return null;
  }

  return { business, settings };
}

export async function OPTIONS(request: Request) {
  const origin = request.headers.get("origin");
  const slug = new URL(request.url).searchParams.get("slug");

  if (!origin || !validSlug(slug)) {
    return new Response(null, { status: 400 });
  }

  const authorized = await getAuthorizedBusiness(slug, origin);

  if (!authorized) {
    return new Response(null, { status: 403 });
  }

  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(origin),
      "Access-Control-Max-Age": "600",
    },
  });
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const slug = new URL(request.url).searchParams.get("slug");
  const authorization = request.headers.get("authorization");

  if (!origin || !validSlug(slug)) {
    return Response.json(
      { error: "Invalid public chat request." },
      { status: 400 }
    );
  }

  if (!authorization?.startsWith("Bearer ")) {
    return Response.json(
      { error: "A valid chat session is required." },
      { status: 401 }
    );
  }

  const rawToken = authorization.slice(7).trim();

  if (!/^[a-f0-9]{64}$/.test(rawToken)) {
    return Response.json(
      { error: "A valid chat session is required." },
      { status: 401 }
    );
  }

  const session = await validatePublicChatSession(rawToken);

  if (!session) {
    return Response.json(
      { error: "Your chat session is invalid or expired." },
      { status: 401 }
    );
  }

  const admin = createAdminClient();

  const { data: business, error: businessError } = await admin
    .from("businesses")
    .select("id, name")
    .eq("id", session.businessId)
    .eq("slug", slug)
    .maybeSingle();

  if (businessError || !business) {
    return Response.json(
      { error: "Chat session not found." },
      { status: 404 }
    );
  }

  const { data: settings, error: settingsError } = await admin
    .from("business_settings")
    .select(
      "public_chat_enabled, allowed_origins, require_contact_for_handoff, contact_phone_optional"
    )
    .eq("business_id", business.id)
    .maybeSingle();

  if (
    settingsError ||
    !settings?.public_chat_enabled ||
    !isAllowedPublicChatOrigin(origin, settings.allowed_origins ?? [])
  ) {
    return Response.json(
      { error: "This chat session is not authorized." },
      { status: 403 }
    );
  }

  let visitorIdentifier: string;

  try {
    visitorIdentifier = getPublicChatVisitorIdentifier(request);
  } catch {
    return Response.json(
      { error: "Unable to verify this request." },
      { status: 403 }
    );
  }

  let body: { message?: unknown };

  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "Invalid request body." },
      { status: 400 }
    );
  }

  const question =
    typeof body.message === "string" ? body.message.trim() : "";

  if (!question || question.length > MAX_MESSAGE_LENGTH) {
    return Response.json(
      { error: "Messages must contain between 1 and 4000 characters." },
      { status: 400 }
    );
  }

  const headers = {
    ...corsHeaders(origin),
    "Cache-Control": "no-cache, no-transform",
  };

  try {
    const allowed = await checkPublicChatRateLimit(
      business.id,
      visitorIdentifier,
      "message"
    );

    if (!allowed) {
      return Response.json(
        { error: "You're sending messages too quickly. Please try again shortly." },
        { status: 429, headers }
      );
    }
  } catch {
    return Response.json(
      { error: "Chat is temporarily unavailable." },
      { status: 503, headers }
    );
  }

  const { data: conversation, error: conversationError } = await admin
    .from("conversations")
    .select(
      "id, status, handling_mode, customer_name, customer_email, customer_phone"
    )
    .eq("id", session.conversationId)
    .eq("business_id", business.id)
    .eq("channel", "website")
    .maybeSingle();

  if (conversationError || !conversation) {
    return Response.json(
      { error: "Conversation not found." },
      { status: 404, headers }
    );
  }

  if (["resolved", "closed"].includes(conversation.status)) {
    return Response.json(
      { error: "This conversation is closed. Please start a new chat." },
      { status: 409, headers }
    );
  }

  const { data: storedState, error: stateError } = await admin
    .from("conversation_agent_state")
    .select("state, version")
    .eq("conversation_id", conversation.id)
    .eq("business_id", business.id)
    .maybeSingle();

  if (stateError) {
    return Response.json(
      { error: "Unable to load conversation state." },
      { status: 500, headers }
    );
  }

  const conversationState = readStoredState(storedState?.state);
  const expectedStateVersion = storedState?.version ?? 0;

  const { data: previousMessages, error: historyError } = await admin
    .from("conversation_messages")
    .select("sender_type, content")
    .eq("conversation_id", conversation.id)
    .eq("business_id", business.id)
    .eq("visibility", "public")
    .in("sender_type", ["customer", "assistant"])
    .order("created_at", { ascending: false })
    .limit(12);

  if (historyError) {
    return Response.json(
      { error: "Unable to load conversation history." },
      { status: 500, headers }
    );
  }

  const conversationHistory = (previousMessages ?? [])
    .reverse()
    .map((message) => ({
      role: message.sender_type === "assistant" ? "assistant" as const : "user" as const,
      content: message.content,
    }));

  const { error: customerMessageError } = await admin
    .from("conversation_messages")
    .insert({
      business_id: business.id,
      conversation_id: conversation.id,
      sender_type: "customer",
      visibility: "public",
      content: question,
    });

  if (customerMessageError) {
    return Response.json(
      { error: "Unable to save your message." },
      { status: 500, headers }
    );
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const startTime = Date.now();
      const trace: Array<{ timestamp: string; event: string }> = [];

      const send = (data: Record<string, unknown>) => {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(data)}\n\n`)
        );
      };

      try {
        if (conversation.handling_mode !== "ai") {
          const staffReply =
            "Your message has been received. A member of our support team will respond here as soon as possible.";

          const { error: acknowledgementError } = await admin
            .from("conversation_messages")
            .insert({
              business_id: business.id,
              conversation_id: conversation.id,
              sender_type: "assistant",
              visibility: "public",
              content: staffReply,
              metadata: {
                automated: true,
                handling_mode: conversation.handling_mode,
              },
            });

          if (acknowledgementError) {
            throw new Error("Unable to save staff-handoff acknowledgement.");
          }

          const event = "AI response skipped because the conversation is owned by human support.";
          const timestamp = new Date().toISOString();
          trace.push({ timestamp, event });
          send({ type: "event", event, timestamp });

          send({
            type: "result",
            answer: staffReply,
            events: [event],
            escalated: true,
            toolsUsed: 0,
            conversationId: conversation.id,
            observability: {
              latencyMs: Date.now() - startTime,
              eventCount: trace.length,
              toolsUsed: 0,
              escalated: true,
              trace,
            },
          });

          return;
        }

        const rawState =
          storedState?.state &&
          typeof storedState.state === "object" &&
          !Array.isArray(storedState.state)
            ? storedState.state as Record<string, unknown>
            : {};

        const existingHandoff = readPublicHandoffState(
          rawState.publicHandoff
        );

        const existingContact = readPublicHandoffContact(conversation);

        const requireContact =
          settings.require_contact_for_handoff ?? true;

        const phoneOptional =
          settings.contact_phone_optional ?? true;

        const handoffPending =
          existingHandoff !== null &&
          [
            "awaiting_name",
            "awaiting_email",
            "awaiting_phone",
            "ready",
            "declined",
          ].includes(existingHandoff.status);

        const isNewHumanRequest =
          !handoffPending &&
          conversation.handling_mode === "ai" &&
          HUMAN_REQUEST_PATTERN.test(question);

        let handoffResult:
          | ReturnType<typeof startPublicHandoff>
          | ReturnType<typeof advancePublicHandoff>
          | null = null;

        if (handoffPending) {
          handoffResult = advancePublicHandoff(
            existingHandoff!,
            question,
            existingContact,
            { requireContact, phoneOptional }
          );
        } else if (isNewHumanRequest) {
          handoffResult = startPublicHandoff({
            requireContact,
            phoneOptional,
            existingContact,
          });
        }

        if (handoffResult) {
          const contact = handoffResult.contact;

          const contactChanged =
            contact.customerName !== conversation.customer_name ||
            contact.customerEmail !== conversation.customer_email ||
            contact.customerPhone !== conversation.customer_phone;

          if (contactChanged) {
            const { data: updatedConversation, error: contactError } =
              await admin
                .from("conversations")
                .update({
                  customer_name: contact.customerName,
                  customer_email: contact.customerEmail,
                  customer_phone: contact.customerPhone,
                })
                .eq("id", conversation.id)
                .eq("business_id", business.id)
                .select("id")
                .maybeSingle();

            if (contactError || !updatedConversation) {
              throw new Error("Unable to save handoff contact details.");
            }
          }

          let escalationSuccess = false;
          let escalationMessage =
            handoffResult.reply ??
            "Your request is being prepared for our support team.";

          if (handoffResult.shouldEscalate) {
            const escalation = await escalateToHuman(
              business.id,
              conversation.id,
              "customer_request",
              `Customer requested human support. Contact collection status: ${handoffResult.state.status}.`
            );

            escalationSuccess = escalation.success;

            if (escalation.success) {
              handoffResult.state.status = "completed";
              escalationMessage =
                "Your request has been sent to our support team. A team member will assist you as soon as possible.";
            } else {
              escalationMessage =
                "I couldn't complete your support request right now. Please try again shortly.";
            }
          }

          const combinedState = {
            ...rawState,
            ...conversationState,
            publicHandoff: handoffResult.state,
          };

          const { data: stateSaved, error: stateSaveError } =
            await admin.rpc("save_conversation_agent_state", {
              p_business_id: business.id,
              p_conversation_id: conversation.id,
              p_state: combinedState,
              p_expected_version: expectedStateVersion,
            });

          if (stateSaveError || stateSaved !== true) {
            throw new Error("Unable to save public handoff state.");
          }

          const { error: assistantMessageError } = await admin
            .from("conversation_messages")
            .insert({
              business_id: business.id,
              conversation_id: conversation.id,
              sender_type: "assistant",
              visibility: "public",
              content: escalationMessage,
            });

          if (assistantMessageError) {
            throw new Error("Unable to save handoff response.");
          }

          const events = [
            "Public human-support handoff processed",
            ...(handoffResult.shouldEscalate
              ? [
                  escalationSuccess
                    ? "Human support escalation created or retrieved"
                    : "Human support escalation failed",
                ]
              : ["Waiting for customer contact response"]),
          ];

          for (const event of events) {
            const timestamp = new Date().toISOString();
            trace.push({ timestamp, event });
            send({ type: "event", event, timestamp });
          }

          send({
            type: "result",
            answer: escalationMessage,
            events,
            escalated: escalationSuccess,
            toolsUsed: handoffResult.shouldEscalate ? 1 : 0,
            conversationState,
            conversationId: conversation.id,
            observability: {
              latencyMs: Date.now() - startTime,
              eventCount: trace.length,
              toolsUsed: handoffResult.shouldEscalate ? 1 : 0,
              escalated: escalationSuccess,
              trace,
            },
          });

        } else {
          const bufferedEvents: string[] = [];

          const result = await runSupportAgent(question, {
            businessId: business.id,
            conversationId: conversation.id,
            businessName: business.name,
            conversationState,
            conversationHistory,
            onEvent: (event) => {
              bufferedEvents.push(event);
            },
          });

          const combinedState = {
            ...rawState,
            ...(result.conversationState ?? conversationState),
          };

          const { data: committed, error: commitError } =
            await admin.rpc("commit_ai_public_response", {
              p_business_id: business.id,
              p_conversation_id: conversation.id,
              p_state: combinedState,
              p_expected_version: expectedStateVersion,
              p_response: result.answer,
            });

          if (commitError) {
            throw new Error("Unable to commit AI response.");
          }

          if (committed !== true) {
            const { data: currentConversation, error: currentError } =
              await admin
                .from("conversations")
                .select("handling_mode, status")
                .eq("id", conversation.id)
                .eq("business_id", business.id)
                .maybeSingle();

            if (currentError || !currentConversation) {
              throw new Error("Unable to verify conversation ownership.");
            }

            if (
              currentConversation.handling_mode !== "ai" ||
              ["resolved", "closed"].includes(currentConversation.status)
            ) {
              const staffReply =
                "Your message has been received. A member of our support team will respond here as soon as possible.";

              const event =
                "AI response withheld because the conversation is no longer owned by AI.";
              const timestamp = new Date().toISOString();
              trace.push({ timestamp, event });
              send({ type: "event", event, timestamp });

              send({
                type: "result",
                answer: staffReply,
                events: [event],
                escalated: true,
                toolsUsed: 0,
                conversationId: conversation.id,
                observability: {
                  latencyMs: Date.now() - startTime,
                  eventCount: trace.length,
                  toolsUsed: 0,
                  escalated: true,
                  trace,
                },
              });

              return;
            }

            throw new Error(
              "AI response was not committed because conversation state changed."
            );
          }

          for (const event of bufferedEvents) {
            const timestamp = new Date().toISOString();
            trace.push({ timestamp, event });
            send({ type: "event", event, timestamp });
          }

          send({
            type: "result",
            ...result,
            conversationId: conversation.id,
            observability: {
              latencyMs: Date.now() - startTime,
              eventCount: trace.length,
              toolsUsed: result.toolsUsed,
              escalated: result.escalated,
              trace,
            },
          });
        }
      } catch (error) {
        console.error("Public support agent error:", error);

        send({
          type: "error",
          error: "The support agent encountered an unexpected error.",
          observability: {
            latencyMs: Date.now() - startTime,
            eventCount: trace.length,
            trace,
          },
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      ...headers,
      "Content-Type": "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
    },
  });
}
