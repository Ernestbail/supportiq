import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  runSupportAgent,
  type AgentConversationState,
} from "@/lib/agent/orchestrator";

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
        ["approved", "denied", "pending_review"].includes(
          String(outcome.status)
        ) &&
        typeof outcome.reason === "string" &&
        typeof outcome.escalated === "boolean" &&
        typeof outcome.escalationCreated === "boolean"
      );
    }) as AgentConversationState["refundOutcomes"],
  };
}

export async function POST(request: Request) {
  const supabase = await createClient();

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return Response.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  let body: {
    question?: unknown;
    businessId?: unknown;
    conversationId?: unknown;
  };

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }

  const question =
    typeof body.question === "string" ? body.question.trim() : "";
  const businessId =
    typeof body.businessId === "string" ? body.businessId.trim() : "";
  const conversationId =
    typeof body.conversationId === "string" && body.conversationId.trim()
      ? body.conversationId.trim()
      : null;

  if (!question) {
    return Response.json(
      { error: "Please enter a message." },
      { status: 400 }
    );
  }

  if (!businessId) {
    return Response.json(
      { error: "A business workspace is required." },
      { status: 400 }
    );
  }

  // Verify membership in the exact requested workspace.
  const { data: membership, error: membershipError } = await supabase
    .from("business_members")
    .select("business_id")
    .eq("user_id", user.id)
    .eq("business_id", businessId)
    .maybeSingle();

  if (membershipError) {
    console.error("Chat membership verification failed:", membershipError.code);
    return Response.json(
      { error: "Unable to verify workspace access." },
      { status: 500 }
    );
  }

  if (!membership) {
    return Response.json(
      { error: "You do not have access to this workspace." },
      { status: 403 }
    );
  }

  const admin = createAdminClient();

  const { data: business, error: businessError } = await admin
    .from("businesses")
    .select("name")
    .eq("id", businessId)
    .single();

  if (businessError || !business) {
    return Response.json(
      { error: "Unable to retrieve business information." },
      { status: 500 }
    );
  }

  let activeConversationId = conversationId;
  let conversationHandlingMode = "ai";
  let conversationStatus = "open";

  if (activeConversationId) {
    const { data: existingConversation, error } = await admin
      .from("conversations")
      .select("id, handling_mode, status")
      .eq("id", activeConversationId)
      .eq("business_id", businessId)
      .maybeSingle();

    if (error) {
      console.error("Conversation lookup failed:", error.code);
      return Response.json(
        { error: "Unable to retrieve conversation." },
        { status: 500 }
      );
    }

    if (!existingConversation) {
      return Response.json(
        { error: "Conversation not found in this workspace." },
        { status: 404 }
      );
    }

    conversationHandlingMode = existingConversation.handling_mode;
    conversationStatus = existingConversation.status;
  } else {
    const { data: createdConversation, error } = await admin
      .from("conversations")
      .insert({
        business_id: businessId,
        created_by: user.id,
        channel: "dashboard",
      })
      .select("id, handling_mode, status")
      .single();

    if (error || !createdConversation) {
      console.error("Conversation creation failed:", error?.code);
      return Response.json(
        { error: "Unable to create conversation." },
        { status: 500 }
      );
    }

    activeConversationId = createdConversation.id;
    conversationHandlingMode = createdConversation.handling_mode;
    conversationStatus = createdConversation.status;
  }

  if (!activeConversationId) {
    return Response.json(
      { error: "Unable to establish a conversation." },
      { status: 500 }
    );
  }

  if (
    conversationHandlingMode !== "ai" ||
    ["resolved", "closed"].includes(conversationStatus)
  ) {
    return Response.json(
      {
        error:
          conversationHandlingMode !== "ai"
            ? "This conversation is currently assigned to human support."
            : "This conversation is closed and cannot receive an AI response.",
      },
      { status: 409 }
    );
  }

  const conversationIdForAgent = activeConversationId;

  // Agent state is loaded only from trusted server-side storage.
  const { data: storedState, error: stateError } = await admin
    .from("conversation_agent_state")
    .select("state, version")
    .eq("conversation_id", activeConversationId)
    .eq("business_id", businessId)
    .maybeSingle();

  if (stateError) {
    console.error("Agent state lookup failed:", stateError.code);
    return Response.json(
      { error: "Unable to load conversation state." },
      { status: 500 }
    );
  }

  const conversationState = readStoredState(storedState?.state);
  const expectedStateVersion = storedState?.version ?? 0;

  // Load recent public conversation history before inserting the new message.
  const { data: previousMessages, error: historyError } = await admin
    .from("conversation_messages")
    .select("sender_type, content")
    .eq("conversation_id", activeConversationId)
    .eq("business_id", businessId)
    .eq("visibility", "public")
    .in("sender_type", ["customer", "assistant"])
    .order("created_at", { ascending: false })
    .limit(12);

  if (historyError) {
    console.error("Conversation history lookup failed:", historyError.code);
    return Response.json(
      { error: "Unable to load conversation history." },
      { status: 500 }
    );
  }

  const conversationHistory = (previousMessages ?? [])
    .reverse()
    .filter(
      (message) =>
        (message.sender_type === "customer" ||
          message.sender_type === "assistant") &&
        typeof message.content === "string"
    )
    .map((message) => ({
      role: message.sender_type === "assistant" ? "assistant" as const : "user" as const,
      content: message.content,
    }));

  const { error: customerMessageError } = await admin
    .from("conversation_messages")
    .insert({
      business_id: businessId,
      conversation_id: activeConversationId,
      sender_type: "customer",
      visibility: "public",
      content: question,
    });

  if (customerMessageError) {
    console.error("Customer message save failed:", customerMessageError.code);
    return Response.json(
      { error: "Unable to save your message." },
      { status: 500 }
    );
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const startTime = Date.now();
      const trace: Array<{ timestamp: string; event: string }> = [];
      const bufferedEvents: string[] = [];

      const send = (data: Record<string, unknown>) => {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(data)}\n\n`)
        );
      };

      try {
        const result = await runSupportAgent(question, {
          businessId,
          conversationId: conversationIdForAgent,
          businessName: business.name,
          conversationState,
          conversationHistory,
          onEvent: (event) => {
            bufferedEvents.push(event);
          },
        });

        const { data: committed, error: commitError } = await admin.rpc(
          "commit_ai_public_response",
          {
            p_business_id: businessId,
            p_conversation_id: activeConversationId,
            p_state: result.conversationState ?? conversationState,
            p_expected_version: expectedStateVersion,
            p_response: result.answer,
          }
        );

        if (commitError) {
          console.error("Atomic AI response commit failed:", commitError.code);
          throw new Error("Unable to commit AI response.");
        }

        if (committed !== true) {
          const { data: currentConversation, error: currentError } = await admin
            .from("conversations")
            .select("handling_mode, status")
            .eq("id", activeConversationId)
            .eq("business_id", businessId)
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
              conversationId: activeConversationId,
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
          conversationId: activeConversationId,
          observability: {
            latencyMs: Date.now() - startTime,
            eventCount: trace.length,
            toolsUsed: result.toolsUsed,
            escalated: result.escalated,
            estimatedCost: 0,
            tokenUsage: null,
            executionMode: "mock-agent",
            trace,
          },
        });
      } catch (error) {
        console.error("SupportIQ agent error:", error);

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
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

export async function GET(request: Request) {
  const supabase = await createClient();

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return Response.json({ error: "Authentication required." }, { status: 401 });
  }

  const url = new URL(request.url);
  const businessId = url.searchParams.get("businessId");

  if (!businessId) {
    return Response.json({ error: "Business ID is required." }, { status: 400 });
  }

  const { data: membership, error: membershipError } = await supabase
    .from("business_members")
    .select("business_id")
    .eq("user_id", user.id)
    .eq("business_id", businessId)
    .maybeSingle();

  if (membershipError) {
    return Response.json({ error: "Unable to verify workspace access." }, { status: 500 });
  }

  if (!membership) {
    return Response.json({ error: "Workspace access denied." }, { status: 403 });
  }

  const admin = createAdminClient();

  const { data: conversation, error: conversationError } = await admin
    .from("conversations")
    .select("id")
    .eq("business_id", businessId)
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (conversationError) {
    console.error("Conversation restore lookup failed:", conversationError.code);
    return Response.json({ error: "Unable to load conversation." }, { status: 500 });
  }

  if (!conversation) {
    return Response.json({
      conversationId: null,
      messages: [],
      conversationState: {
        pendingRefund: false,
        refundOutcomes: [],
      },
    });
  }

  const { data: messages, error: messagesError } = await admin
    .from("conversation_messages")
    .select("sender_type, content")
    .eq("conversation_id", conversation.id)
    .eq("business_id", businessId)
    .eq("visibility", "public")
    .in("sender_type", ["customer", "assistant"])
    .order("created_at", { ascending: true })
    .limit(200);

  if (messagesError) {
    console.error("Conversation messages lookup failed:", messagesError.code);
    return Response.json({ error: "Unable to load messages." }, { status: 500 });
  }

  const { data: storedState, error: stateError } = await admin
    .from("conversation_agent_state")
    .select("state")
    .eq("conversation_id", conversation.id)
    .eq("business_id", businessId)
    .maybeSingle();

  if (stateError) {
    console.error("Conversation state lookup failed:", stateError.code);
    return Response.json({ error: "Unable to load conversation state." }, { status: 500 });
  }

  return Response.json({
    conversationId: conversation.id,
    messages: (messages ?? []).map((message) => ({
      role: message.sender_type === "customer" ? "user" : "assistant",
      content: message.content,
    })),
    conversationState: readStoredState(storedState?.state),
  });
}
