import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";


const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ALLOWED_ROLES = ["owner", "admin", "agent"];

export async function GET(request: NextRequest) {
  const businessId = new URL(request.url).searchParams.get("businessId");

  try {
    const supabase = await createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: "You must be signed in to view knowledge articles." },
        { status: 401 }
      );
    }

    if (!businessId || !UUID_REGEX.test(businessId)) {
      return NextResponse.json(
        { error: "A valid business ID is required." },
        { status: 400 }
      );
    }

    const { data: membership, error: membershipError } = await supabase
      .from("business_members")
      .select("role")
      .eq("business_id", businessId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (membershipError) {
      console.error("Knowledge membership lookup failed:", membershipError);
      return NextResponse.json(
        { error: "Could not verify business access." },
        { status: 500 }
      );
    }

    if (!membership || !ALLOWED_ROLES.includes(membership.role)) {
      return NextResponse.json(
        { error: "You do not have permission to view these articles." },
        { status: 403 }
      );
    }

    const [itemsResult, versionsResult, eventsResult] = await Promise.all([
      supabase
        .from("business_knowledge_items")
        .select(
          "id, business_id, item_key, category, title, description, created_by, created_at, updated_at"
        )
        .eq("business_id", businessId)
        .order("updated_at", { ascending: false }),

      supabase
        .from("business_knowledge_versions")
        .select(
          "id, item_id, business_id, version_number, content, status, source_document_id, source_type, effective_at, created_by, created_at, submitted_by, submitted_at, approved_by, approved_at, rejected_by, rejected_at, review_notes, superseded_at, superseded_by, archived_at, archived_by, index_status, index_attempts, index_error, indexed_at"
        )
        .eq("business_id", businessId)
        .order("version_number", { ascending: false }),

      supabase
        .from("business_knowledge_review_events")
        .select(
          "id, item_id, version_id, actor_id, event_type, from_status, to_status, notes, metadata, created_at"
        )
        .eq("business_id", businessId)
        .order("created_at", { ascending: false })
        .limit(100),
    ]);

    if (itemsResult.error || versionsResult.error || eventsResult.error) {
      console.error("Knowledge article query failed:", {
        items: itemsResult.error,
        versions: versionsResult.error,
        events: eventsResult.error,
      });

      return NextResponse.json(
        { error: "Unable to load the knowledge articles." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      role: membership.role,
      items: itemsResult.data ?? [],
      versions: versionsResult.data ?? [],
      events: eventsResult.data ?? [],
    });
  } catch (error) {
    console.error("Knowledge articles request failed:", error);

    return NextResponse.json(
      { error: "Unable to load knowledge articles. Please try again." },
      { status: 500 }
    );
  }
}
