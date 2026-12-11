import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const CONTRIBUTOR_ROLES = ["owner", "admin", "agent"];
const ADMIN_ROLES = ["owner", "admin"];

const ACTIONS = [
  "edit",
  "submit",
  "return",
  "approve",
  "publish",
  "archive",
  "restore",
] as const;

type LifecycleAction = (typeof ACTIONS)[number];

type RequestBody = {
  businessId?: unknown;
  versionId?: unknown;
  action?: unknown;
  content?: unknown;
  notes?: unknown;
};

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: "You must be signed in to manage knowledge articles." },
        { status: 401 }
      );
    }

    let body: RequestBody;

    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid request body." },
        { status: 400 }
      );
    }

    const { businessId, versionId, action, content, notes } = body;

    if (
      typeof businessId !== "string" ||
      !UUID_REGEX.test(businessId) ||
      typeof versionId !== "string" ||
      !UUID_REGEX.test(versionId)
    ) {
      return NextResponse.json(
        { error: "Valid business and version IDs are required." },
        { status: 400 }
      );
    }

    if (
      typeof action !== "string" ||
      !ACTIONS.includes(action as LifecycleAction)
    ) {
      return NextResponse.json(
        { error: "A valid lifecycle action is required." },
        { status: 400 }
      );
    }

    const lifecycleAction = action as LifecycleAction;

    if (
      lifecycleAction === "edit" &&
      (typeof content !== "string" ||
        content.trim().length === 0 ||
        content.length > 100000)
    ) {
      return NextResponse.json(
        { error: "Draft content must contain between 1 and 100,000 characters." },
        { status: 400 }
      );
    }

    if (
      lifecycleAction === "return" &&
      notes !== undefined &&
      notes !== null &&
      (typeof notes !== "string" || notes.length > 5000)
    ) {
      return NextResponse.json(
        { error: "Review notes must be 5,000 characters or fewer." },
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
      console.error("Lifecycle membership lookup failed:", membershipError);
      return NextResponse.json(
        { error: "Could not verify business access." },
        { status: 500 }
      );
    }

    if (
      !membership ||
      !CONTRIBUTOR_ROLES.includes(membership.role)
    ) {
      return NextResponse.json(
        { error: "You do not have permission to manage these articles." },
        { status: 403 }
      );
    }

    const adminAction = [
      "return",
      "approve",
      "publish",
      "archive",
      "restore",
    ].includes(lifecycleAction);

    if (adminAction && !ADMIN_ROLES.includes(membership.role)) {
      return NextResponse.json(
        { error: "Only business owners and admins can perform this action." },
        { status: 403 }
      );
    }

    const rpcCalls = {
      edit: () =>
        supabase.rpc("update_business_knowledge_draft", {
          p_version_id: versionId,
          p_content: content as string,
        }),
      submit: () =>
        supabase.rpc("submit_business_knowledge_for_review", {
          p_version_id: versionId,
        }),
      return: () =>
        supabase.rpc("return_business_knowledge_to_draft", {
          p_version_id: versionId,
          p_notes: (notes as string | null | undefined) ?? null,
        }),
      approve: () =>
        supabase.rpc("approve_business_knowledge_version", {
          p_version_id: versionId,
        }),
      publish: () =>
        supabase.rpc("publish_business_knowledge_version", {
          p_version_id: versionId,
        }),
      archive: () =>
        supabase.rpc("archive_business_knowledge_version", {
          p_version_id: versionId,
        }),
      restore: () =>
        supabase.rpc("restore_business_knowledge_version", {
          p_version_id: versionId,
        }),
    };

    const { data, error: rpcError } = await rpcCalls[lifecycleAction]();

    if (rpcError) {
      console.error("Knowledge lifecycle operation failed:", {
        action: lifecycleAction,
        businessId,
        versionId,
        error: rpcError,
      });

      return NextResponse.json(
        { error: rpcError.message || "The knowledge operation could not be completed." },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      action: lifecycleAction,
      versionId: data,
      message:
        lifecycleAction === "restore"
          ? "A new draft has been created from the selected historical version."
          : "Knowledge article updated successfully.",
    });
  } catch (error) {
    console.error("Knowledge lifecycle request failed:", error);

    return NextResponse.json(
      { error: "Unable to complete the knowledge operation. Please try again." },
      { status: 500 }
    );
  }
}
