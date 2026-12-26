import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type ActiveRefundPolicyResult =
  | {
      status: "found";
      policy: {
        itemId: string;
        versionId: string;
        versionNumber: number;
        title: string;
        content: string;
      };
    }
  | {
      status: "missing" | "ambiguous";
      policy: null;
    };

export async function getActiveRefundPolicy(
  businessId: string
): Promise<ActiveRefundPolicyResult> {
  if (!UUID_REGEX.test(businessId)) {
    throw new Error("A valid business ID is required.");
  }

  const supabase = createAdminClient();

  const { data: policyItems, error: itemsError } = await supabase
    .from("business_knowledge_items")
    .select("id, title")
    .eq("business_id", businessId)
    .eq("category", "refund_policy");

  if (itemsError) {
    throw new Error(
      `Could not retrieve refund policy items: ${itemsError.message}`
    );
  }

  if (!policyItems || policyItems.length === 0) {
    return { status: "missing", policy: null };
  }

  const itemIds = policyItems.map((item) => item.id);

  const { data: activeVersions, error: versionsError } = await supabase
    .from("business_knowledge_versions")
    .select("id, item_id, version_number, content")
    .eq("business_id", businessId)
    .eq("status", "active")
    .in("item_id", itemIds);

  if (versionsError) {
    throw new Error(
      `Could not retrieve active refund policy versions: ${versionsError.message}`
    );
  }

  if (!activeVersions || activeVersions.length === 0) {
    return { status: "missing", policy: null };
  }

  if (activeVersions.length !== 1) {
    return { status: "ambiguous", policy: null };
  }

  const activeVersion = activeVersions[0];
  const policyItem = policyItems.find(
    (item) => item.id === activeVersion.item_id
  );

  if (!policyItem || !activeVersion.content.trim()) {
    return { status: "missing", policy: null };
  }

  return {
    status: "found",
    policy: {
      itemId: policyItem.id,
      versionId: activeVersion.id,
      versionNumber: activeVersion.version_number,
      title: policyItem.title,
      content: activeVersion.content,
    },
  };
}