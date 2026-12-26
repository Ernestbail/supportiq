import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(
  request: Request,
  context: { params: Promise<{ conversationId: string }> }
) {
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

  const { conversationId } = await context.params;
  const { searchParams } = new URL(request.url);
  const businessId = searchParams.get("businessId")?.trim() ?? "";

  if (
    !UUID_PATTERN.test(conversationId) ||
    !UUID_PATTERN.test(businessId)
  ) {
    return Response.json(
      { error: "Valid business and conversation IDs are required." },
      { status: 400 }
    );
  }

  const { data: membership, error: membershipError } = await supabase
    .from("business_members")
    .select("role")
    .eq("user_id", user.id)
    .eq("business_id", businessId)
    .maybeSingle();

  if (membershipError) {
    console.error(
      "Conversation membership verification failed:",
      membershipError.code
    );
    return Response.json(
      { error: "Unable to verify workspace access." },
      { status: 500 }
    );
  }

  if (
    !membership ||
    !["owner", "admin", "agent"].includes(membership.role)
  ) {
    return Response.json(
      { error: "You do not have access to this workspace." },
      { status: 403 }
    );
  }

  const admin = createAdminClient();

  const { data: conversation, error: conversationError } = await admin
    .from("conversations")
    .select(
      "id, business_id, channel, status, customer_name, customer_email, customer_phone, assigned_to, last_message_at, created_at, updated_at"
    )
    .eq("id", conversationId)
    .eq("business_id", businessId)
    .maybeSingle();

  if (conversationError) {
    console.error(
      "Conversation detail lookup failed:",
      conversationError.code
    );
    return Response.json(
      { error: "Unable to load conversation." },
      { status: 500 }
    );
  }

  if (!conversation) {
    return Response.json(
      { error: "Conversation not found." },
      { status: 404 }
    );
  }

  const { data: messages, error: messagesError } = await admin
    .from("conversation_messages")
    .select(
      "id, sender_type, visibility, content, metadata, created_at"
    )
    .eq("conversation_id", conversationId)
    .eq("business_id", businessId)
    .order("created_at", { ascending: true })
    .limit(500);

  if (messagesError) {
    console.error(
      "Conversation messages lookup failed:",
      messagesError.code
    );
    return Response.json(
      { error: "Unable to load conversation messages." },
      { status: 500 }
    );
  }

  return Response.json(
    {
      conversation,
      messages: messages ?? [],
    },
    {
      headers: {
        "Cache-Control": "private, no-store",
      },
    }
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ conversationId: string }> }
) {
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

  const { conversationId } = await context.params;

  let body: {
    businessId?: unknown;
    content?: unknown;
    visibility?: unknown;
  };

  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "Invalid request." },
      { status: 400 }
    );
  }

  const businessId =
    typeof body.businessId === "string" ? body.businessId.trim() : "";
  const content =
    typeof body.content === "string" ? body.content.trim() : "";
  const visibility = body.visibility;

  if (
    !UUID_PATTERN.test(conversationId) ||
    !UUID_PATTERN.test(businessId)
  ) {
    return Response.json(
      { error: "Valid business and conversation IDs are required." },
      { status: 400 }
    );
  }

  if (!content || content.length > 20000) {
    return Response.json(
      { error: "Message must contain between 1 and 20,000 characters." },
      { status: 400 }
    );
  }

  if (visibility !== "public" && visibility !== "internal") {
    return Response.json(
      { error: "Message visibility must be public or internal." },
      { status: 400 }
    );
  }

  const { data: membership, error: membershipError } = await supabase
    .from("business_members")
    .select("role")
    .eq("user_id", user.id)
    .eq("business_id", businessId)
    .maybeSingle();

  if (membershipError) {
    console.error(
      "Message membership verification failed:",
      membershipError.code
    );
    return Response.json(
      { error: "Unable to verify workspace access." },
      { status: 500 }
    );
  }

  if (
    !membership ||
    !["owner", "admin", "agent"].includes(membership.role)
  ) {
    return Response.json(
      { error: "You do not have access to this workspace." },
      { status: 403 }
    );
  }

  const admin = createAdminClient();

  const { data: conversation, error: conversationError } = await admin
    .from("conversations")
    .select("id, status")
    .eq("id", conversationId)
    .eq("business_id", businessId)
    .maybeSingle();

  if (conversationError) {
    console.error(
      "Message conversation lookup failed:",
      conversationError.code
    );
    return Response.json(
      { error: "Unable to retrieve conversation." },
      { status: 500 }
    );
  }

  if (!conversation) {
    return Response.json(
      { error: "Conversation not found." },
      { status: 404 }
    );
  }

  if (
    visibility === "public" &&
    ["resolved", "closed"].includes(conversation.status)
  ) {
    return Response.json(
      { error: "Reopen this conversation before sending a reply." },
      { status: 409 }
    );
  }

  const { data: message, error: messageError } = await admin
    .from("conversation_messages")
    .insert({
      business_id: businessId,
      conversation_id: conversationId,
      sender_type: "staff",
      visibility,
      content,
      metadata: {
        staff_user_id: user.id,
      },
    })
    .select("id, sender_type, visibility, content, metadata, created_at")
    .single();

  if (messageError || !message) {
    console.error("Staff message insert failed:", messageError?.code);
    return Response.json(
      { error: "Unable to save message." },
      { status: 500 }
    );
  }

  return Response.json(
    { message },
    {
      status: 201,
      headers: {
        "Cache-Control": "private, no-store",
      },
    }
  );
}


export async function PATCH(
  request: Request,
  context: { params: Promise<{ conversationId: string }> }
) {
  try {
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

    const { conversationId } = await context.params;
    const { searchParams } = new URL(request.url);
    const businessId = searchParams.get("businessId")?.trim() ?? "";

    if (
      !UUID_PATTERN.test(conversationId) ||
      !UUID_PATTERN.test(businessId)
    ) {
      return Response.json(
        { error: "Valid business and conversation IDs are required." },
        { status: 400 }
      );
    }

    let body: {
      action?: unknown;
      assignedTo?: unknown;
    };

    try {
      body = await request.json();
    } catch {
      return Response.json(
        { error: "Invalid request body." },
        { status: 400 }
      );
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return Response.json(
        { error: "Invalid request body." },
        { status: 400 }
      );
    }

    const { action } = body;
    const assignedTo = body.assignedTo;

    const allowedActions = [
      "take_over",
      "assign",
      "reassign",
      "return_to_ai",
    ] as const;

    if (
      typeof action !== "string" ||
      !allowedActions.includes(action as (typeof allowedActions)[number])
    ) {
      return Response.json(
        { error: "Unsupported ownership action." },
        { status: 400 }
      );
    }

    if (
      assignedTo !== undefined &&
      assignedTo !== null &&
      typeof assignedTo !== "string"
    ) {
      return Response.json(
        { error: "Invalid staff member ID." },
        { status: 400 }
      );
    }

    const targetWasProvided =
      assignedTo !== undefined && assignedTo !== null;

    if (
      (action === "take_over" || action === "return_to_ai") &&
      targetWasProvided
    ) {
      return Response.json(
        { error: "This action does not accept an assignee." },
        { status: 400 }
      );
    }

    const { data: membership, error: membershipError } = await supabase
      .from("business_members")
      .select("role")
      .eq("user_id", user.id)
      .eq("business_id", businessId)
      .maybeSingle();

    if (membershipError) {
      console.error(
        "Conversation ownership membership check failed:",
        membershipError.code
      );

      return Response.json(
        { error: "Unable to verify workspace access." },
        { status: 500 }
      );
    }

    const role = membership?.role;

    if (!membership || !["owner", "admin", "agent"].includes(role)) {
      return Response.json(
        { error: "You do not have permission to manage this conversation." },
        { status: 403 }
      );
    }

    let targetUserId: string | null = null;

    if (action === "assign") {
      targetUserId =
        typeof assignedTo === "string" ? assignedTo.trim() : user.id;

      if (!UUID_PATTERN.test(targetUserId)) {
        return Response.json(
          { error: "Invalid staff member ID." },
          { status: 400 }
        );
      }

      if (
        targetUserId !== user.id &&
        !["owner", "admin"].includes(role)
      ) {
        return Response.json(
          { error: "Only owners and admins can assign another staff member." },
          { status: 403 }
        );
      }
    }

    if (action === "reassign") {
      if (typeof assignedTo !== "string" || !assignedTo.trim()) {
        return Response.json(
          { error: "A staff member is required for reassignment." },
          { status: 400 }
        );
      }

      targetUserId = assignedTo.trim();

      if (!UUID_PATTERN.test(targetUserId)) {
        return Response.json(
          { error: "Invalid staff member ID." },
          { status: 400 }
        );
      }

      if (!["owner", "admin"].includes(role)) {
        return Response.json(
          { error: "Only owners and admins can reassign conversations." },
          { status: 403 }
        );
      }
    }

    const admin = createAdminClient();

    const { data, error } = await admin.rpc(
      "manage_conversation_ownership",
      {
        p_business_id: businessId,
        p_conversation_id: conversationId,
        p_action: action,
        p_changed_by: user.id,
        p_assigned_to: targetUserId,
      }
    );

    if (error) {
      console.error("Conversation ownership RPC failed:", error.code);

      if (error.code === "P0001") {
        return Response.json(
          { error: "This ownership change is not allowed in the conversation's current state." },
          {
            status: 409,
            headers: { "Cache-Control": "private, no-store" },
          }
        );
      }

      return Response.json(
        { error: "Unable to update conversation ownership." },
        {
          status: 500,
          headers: { "Cache-Control": "private, no-store" },
        }
      );
    }

    const ownership = Array.isArray(data) ? data[0] : data;

    if (!ownership) {
      return Response.json(
        { error: "Conversation not found or ownership could not be updated." },
        {
          status: 409,
          headers: { "Cache-Control": "private, no-store" },
        }
      );
    }

    return Response.json(
      { ownership },
      {
        headers: { "Cache-Control": "private, no-store" },
      }
    );
  } catch (error) {
    console.error(
      "Conversation ownership request failed:",
      error instanceof Error ? error.name : "Unknown error"
    );

    return Response.json(
      { error: "Unable to update conversation ownership." },
      {
        status: 500,
        headers: { "Cache-Control": "private, no-store" },
      }
    );
  }
}
