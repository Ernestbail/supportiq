import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

const ALLOWED_ROLES = ["owner", "admin", "agent"];

export async function GET(request: Request) {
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

  const url = new URL(request.url);
  const businessId = url.searchParams.get("businessId");

  if (!businessId) {
    return Response.json(
      { error: "Business ID is required." },
      { status: 400 }
    );
  }

  const { data: membership, error: membershipError } = await supabase
    .from("business_members")
    .select("business_id, role")
    .eq("user_id", user.id)
    .eq("business_id", businessId)
    .maybeSingle();

  if (membershipError) {
    console.error("Escalation membership check failed:", membershipError.code);
    return Response.json(
      { error: "Unable to verify workspace access." },
      { status: 500 }
    );
  }

  if (!membership || !ALLOWED_ROLES.includes(membership.role)) {
    return Response.json(
      { error: "You do not have permission to view escalations." },
      { status: 403 }
    );
  }

  const { data: escalations, error: escalationError, count: escalationCount } =
    await supabase
      .from("support_escalations")
      .select(
        "id, conversation_id, reason, details, status, assigned_to, created_at",
        { count: "exact" }
      )
      .eq("business_id", businessId)
      .order("created_at", { ascending: false })
      .limit(100);

  if (escalationError) {
    console.error("Escalation lookup failed:", escalationError.code);
    return Response.json(
      { error: "Unable to load escalations." },
      { status: 500 }
    );
  }

  const { data: members, error: membersError } = await supabase
    .from("business_members")
    .select("user_id, role")
    .eq("business_id", businessId)
    .in("role", ALLOWED_ROLES)
    .order("role", { ascending: true });

  if (membersError) {
    console.error("Escalation staff lookup failed:", membersError.code);
    return Response.json(
      { error: "Unable to load authorized team members." },
      { status: 500 }
    );
  }

  return Response.json({
    escalations: escalations ?? [],
    escalationCount: escalationCount ?? 0,
    members: members ?? [],
    currentUserId: user.id,
    currentUserRole: membership.role,
  });
}


export async function PATCH(request: Request) {
  const noStore = { "Cache-Control": "no-store", Pragma: "no-cache" };
  const respond = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: noStore });

  // Require a same-origin browser mutation request.
  const requestOrigin = new URL(request.url).origin;
  const origin = request.headers.get("origin");

  if (!origin || origin !== requestOrigin) {
    return respond({ error: "Invalid request origin." }, 403);
  }

  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return respond({ error: "Authentication required." }, 401);
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return respond({ error: "Invalid request body." }, 400);
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return respond({ error: "Invalid request body." }, 400);
  }

  const input = body as Record<string, unknown>;
  const { businessId, escalationId, action, assignedTo } = input;

  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  if (
    typeof businessId !== "string" ||
    !uuidPattern.test(businessId) ||
    typeof escalationId !== "string" ||
    !uuidPattern.test(escalationId)
  ) {
    return respond(
      { error: "Valid business and escalation IDs are required." },
      400,
    );
  }

  if (action !== "assign" && action !== "resolve") {
    return respond({ error: "Unsupported action." }, 400);
  }

  if (
    assignedTo !== undefined &&
    assignedTo !== null &&
    typeof assignedTo !== "string"
  ) {
    return respond({ error: "Invalid staff member ID." }, 400);
  }

  if (action === "resolve" && assignedTo != null) {
    return respond(
      { error: "Resolving an escalation cannot specify an assignee." },
      400,
    );
  }

  const { data: membership, error: membershipError } = await supabase
    .from("business_members")
    .select("business_id, role")
    .eq("user_id", user.id)
    .eq("business_id", businessId)
    .maybeSingle();

  if (membershipError) {
    console.error("Escalation membership check failed:", membershipError.code);
    return respond({ error: "Unable to verify workspace access." }, 500);
  }

  if (!membership || !ALLOWED_ROLES.includes(membership.role)) {
    return respond(
      { error: "You do not have permission to manage escalations." },
      403,
    );
  }

  let targetUserId: string | null = null;

  if (action === "assign") {
    targetUserId =
      typeof assignedTo === "string" ? assignedTo.trim() : user.id;

    if (!uuidPattern.test(targetUserId)) {
      return respond({ error: "Invalid staff member ID." }, 400);
    }

    if (
      targetUserId !== user.id &&
      !["owner", "admin"].includes(membership.role)
    ) {
      return respond(
        { error: "Only owners and admins can assign escalations to other staff." },
        403,
      );
    }

    const { data: targetMembership, error: targetError } = await supabase
      .from("business_members")
      .select("user_id, role")
      .eq("business_id", businessId)
      .eq("user_id", targetUserId)
      .maybeSingle();

    if (targetError) {
      console.error("Assignee membership check failed:", targetError.code);
      return respond(
        { error: "Unable to verify the selected staff member." },
        500,
      );
    }

    if (
      !targetMembership ||
      !ALLOWED_ROLES.includes(targetMembership.role)
    ) {
      return respond(
        {
          error:
            "The selected staff member is not an authorized member of this business.",
        },
        400,
      );
    }
  }

  const admin = createAdminClient();
  const { data, error: updateError } = await admin.rpc(
    "manage_support_escalation",
    {
      p_business_id: businessId,
      p_escalation_id: escalationId,
      p_action: action,
      // Never accept the audit actor from client input.
      p_changed_by: user.id,
      p_assigned_to: targetUserId,
    },
  );

  if (updateError) {
    console.error("Escalation RPC failed:", updateError.code);

    // Map known database domain errors without exposing database messages.
    if (updateError.code === "P0001") {
      const message = updateError.message ?? "";

      if (/not authorized|only owners and admins/i.test(message)) {
        return respond({ error: "You do not have permission to perform this action." }, 403);
      }

      if (/already belongs|reopen the conversation/i.test(message)) {
        return respond({ error: "The escalation or conversation state has changed. Refresh and try again." }, 409);
      }

      if (/assignee is not an authorized|assignee is required|unsupported escalation action|cannot specify an assignee/i.test(message)) {
        return respond({ error: "The escalation request is invalid." }, 400);
      }

      if (/acting staff member is required/i.test(message)) {
        return respond({ error: "Authentication is required to perform this action." }, 401);
      }
    }

    return respond({ error: "Unable to update the escalation." }, 500);
  }

  const escalation = Array.isArray(data) ? data[0] : null;

  if (!escalation) {
    return respond(
      { error: "Escalation not found or is no longer active." },
      409,
    );
  }

  return respond({ escalation });
}
