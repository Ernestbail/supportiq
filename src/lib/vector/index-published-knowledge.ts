import "server-only";

import { createHash } from "node:crypto";
import { createAdminClient } from "../supabase/admin";
import { chunkDocumentText } from "../knowledge/chunk-document";
import { generateEmbedding } from "./embeddings";
import { COLLECTION_NAME, getQdrantClient } from "./client";

type KnowledgeClaim = {
  id: string;
  business_id: string;
  item_id: string;
  version_number: number;
  content: string;
  item_key: string;
  title: string;
  category: string;
  claim_token: string;
};

export type PublishedKnowledgeIndexResult =
  | { status: "idle" }
  | { status: "indexed"; versionId: string; indexedChunks: number }
  | { status: "stale"; versionId: string }
  | { status: "failed"; versionId: string; error: string };

function createPointId(
  businessId: string,
  versionId: string,
  chunkIndex: number,
): string {
  const hash = createHash("sha256")
    .update(`${businessId}:${versionId}:${chunkIndex}`)
    .digest("hex");
  const hex = hash.slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const value = hex.join("");
  return [
    value.slice(0, 8),
    value.slice(8, 12),
    value.slice(12, 16),
    value.slice(16, 20),
    value.slice(20, 32),
  ].join("-");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown indexing error";
}

async function renewLease(
  admin: ReturnType<typeof createAdminClient>,
  claim: KnowledgeClaim,
): Promise<boolean> {
  const { data, error } = await admin.rpc(
    "renew_business_knowledge_indexing_lease",
    {
      p_version_id: claim.id,
      p_claim_token: claim.claim_token,
      p_lease_seconds: 300,
    },
  );

  if (error) {
    throw new Error(`Could not renew indexing lease: ${error.message}`);
  }

  return data === true;
}

/**
 * Claims and indexes one active, published knowledge version.
 * Invoke only from trusted server-side code.
 */
export async function indexNextPublishedKnowledgeVersion():
Promise<PublishedKnowledgeIndexResult> {
  const admin = createAdminClient();
  const { data, error } = await admin.rpc(
    "claim_next_business_knowledge_version",
    { p_lease_seconds: 300 },
  );

  if (error) {
    throw new Error(`Could not claim knowledge version: ${error.message}`);
  }

  const claim = Array.isArray(data)
    ? (data[0] as KnowledgeClaim | undefined)
    : undefined;

  if (!claim) return { status: "idle" };

  try {
    if (
      !claim.id ||
      !claim.business_id ||
      !claim.claim_token ||
      !claim.content?.trim()
    ) {
      throw new Error("The indexing claim is missing required data.");
    }

    const chunks = chunkDocumentText(claim.content);
    if (chunks.length === 0) {
      throw new Error("No searchable chunks were created.");
    }

    // Generate embeddings and renew the lease after each chunk.
    const points = [];

    for (const chunk of chunks) {
      const embeddingText = [
        claim.title,
        claim.item_key,
        claim.category,
        chunk.content,
      ].join("\n");

      const vector = await generateEmbedding(embeddingText);

      const stillOwned = await renewLease(admin, claim);
      if (!stillOwned) {
        return { status: "stale", versionId: claim.id };
      }

      points.push({
        id: createPointId(claim.business_id, claim.id, chunk.chunkIndex),
        vector,
        payload: {
          business_id: claim.business_id,
          version_id: claim.id,
          item_id: claim.item_id,
          version_number: claim.version_number,
          item_key: claim.item_key,
          title: claim.title,
          category: claim.category,
          content: chunk.content,
          chunk_index: chunk.chunkIndex,
          source: "published_knowledge_version",
        },
      });
    }

    // Confirm ownership and active status immediately before the Qdrant write.
    const { data: current, error: currentError } = await admin
      .from("business_knowledge_versions")
      .select("id, index_lease_expires_at")
      .eq("id", claim.id)
      .eq("business_id", claim.business_id)
      .eq("status", "active")
      .eq("index_status", "processing")
      .eq("index_claim_token", claim.claim_token)
      .maybeSingle();

    if (currentError) {
      throw new Error(
        `Could not verify indexing claim: ${currentError.message}`,
      );
    }

    if (
      !current ||
      !current.index_lease_expires_at ||
      new Date(current.index_lease_expires_at).getTime() <= Date.now()
    ) {
      return { status: "stale", versionId: claim.id };
    }

    const qdrant = getQdrantClient();
    await qdrant.upsert(COLLECTION_NAME, {
      points,
      wait: true,
    });

    const { data: completed, error: completionError } = await admin.rpc(
      "complete_business_knowledge_indexing",
      {
        p_version_id: claim.id,
        p_claim_token: claim.claim_token,
      },
    );

    if (completionError) {
      throw new Error(
        `Could not complete indexing: ${completionError.message}`,
      );
    }

    if (completed !== true) {
      return { status: "stale", versionId: claim.id };
    }

    return {
      status: "indexed",
      versionId: claim.id,
      indexedChunks: points.length,
    };
  } catch (error) {
    const message = errorMessage(error);
    const { data: failed, error: failureError } = await admin.rpc(
      "fail_business_knowledge_indexing",
      {
        p_version_id: claim.id,
        p_claim_token: claim.claim_token,
        p_error: message.slice(0, 2000),
      },
    );

    if (failureError) {
      throw new Error(
        `Indexing failed (${message}); recording failure also failed: ${failureError.message}`,
      );
    }

    if (failed !== true) {
      return { status: "stale", versionId: claim.id };
    }

    return {
      status: "failed",
      versionId: claim.id,
      error: message,
    };
  }
}
