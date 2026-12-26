import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

  const { searchParams } = new URL(request.url);
  const businessId = searchParams.get("businessId")?.trim() ?? "";

  if (!UUID_PATTERN.test(businessId)) {
    return Response.json(
      { error: "A valid business workspace is required." },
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

  const { data: conversations, error } = await admin
    .from("conversations")
    .select(
      "id, channel, status, customer_name, customer_email, customer_phone, assigned_to, last_message_at, created_at, updated_at"
    )
    .eq("business_id", businessId)
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(100);

  if (error) {
    console.error("Conversation list lookup failed:", error.code);
    return Response.json(
      { error: "Unable to load conversations." },
      { status: 500 }
    );
  }

  return Response.json(
    { conversations: conversations ?? [] },
    {
      headers: {
        "Cache-Control": "private, no-store",
      },
    }
  );
}
