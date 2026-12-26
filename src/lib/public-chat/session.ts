
import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { hashPublicSessionToken } from "./security";

export interface PublicChatSession {
  id: string;
  businessId: string;
  conversationId: string;
  expiresAt: string;
}

export async function validatePublicChatSession(
  rawToken: string,
  expectedBusinessId?: string
): Promise<PublicChatSession | null> {
  if (
    typeof rawToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(rawToken)
  ) {
    return null;
  }

  const tokenHash = hashPublicSessionToken(rawToken);
  const admin = createAdminClient();

  const { data: session, error } = await admin
    .from("conversation_public_sessions")
    .select(
      "id, business_id, conversation_id, expires_at, revoked_at"
    )
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (error || !session) {
    return null;
  }

  if (
    session.revoked_at !== null ||
    new Date(session.expires_at).getTime() <= Date.now()
  ) {
    return null;
  }

  if (
    expectedBusinessId &&
    session.business_id !== expectedBusinessId
  ) {
    return null;
  }

  const { error: updateError } = await admin
    .from("conversation_public_sessions")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", session.id)
    .eq("business_id", session.business_id)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString());

  if (updateError) {
    console.error(
      "Public session activity update failed:",
      updateError.code
    );
    return null;
  }

  return {
    id: session.id,
    businessId: session.business_id,
    conversationId: session.conversation_id,
    expiresAt: session.expires_at,
  };
}
