import "server-only";

import { getQdrantClient, COLLECTION_NAME } from "@/lib/vector/client";
import { generateEmbedding } from "@/lib/vector/embeddings";
import { createAdminClient } from "@/lib/supabase/admin";

export type PublishedKnowledgeMatch = {
  versionId: string;
  itemId: string;
  versionNumber: number;
  title: string;
  category: string;
  content: string;
  chunkIndex: number;
  score: number;
};

type QdrantPayload = Record<string, unknown>;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is QdrantPayload {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(payload: QdrantPayload, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim() ? value : null;
}

function readNumber(payload: QdrantPayload, key: string): number | null {
  const value = payload[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export async function searchPublishedKnowledge(
  question: string,
  businessId: string,
  limit = 5
): Promise<PublishedKnowledgeMatch[]> {
  const normalizedQuestion = question.trim();

  if (!normalizedQuestion || normalizedQuestion.length > 4000) {
    throw new Error("A valid knowledge search question is required.");
  }

  if (!UUID_REGEX.test(businessId)) {
    throw new Error("A valid business ID is required.");
  }

  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new Error("Search limit must be between 1 and 20.");
  }

  const embedding = await generateEmbedding(normalizedQuestion);
  const qdrant = getQdrantClient();

  const { points } = await qdrant.query(COLLECTION_NAME, {
    query: embedding,
    limit: Math.min(limit * 4, 40),
    with_payload: true,
    filter: {
      must: [
        {
          key: "business_id",
          match: { value: businessId },
        },
        {
          key: "source",
          match: { value: "published_knowledge_version" },
        },
      ],
    },
  });

  const candidates: PublishedKnowledgeMatch[] = [];

  for (const result of points) {
    if (!isRecord(result.payload)) continue;

    const payload = result.payload;
    const versionId = readString(payload, "version_id");
    const itemId = readString(payload, "item_id");
    const payloadBusinessId = readString(payload, "business_id");
    const title = readString(payload, "title");
    const category = readString(payload, "category");
    const content = readString(payload, "content");
    const versionNumber = readNumber(payload, "version_number");
    const chunkIndex = readNumber(payload, "chunk_index");

    if (
      !versionId ||
      !itemId ||
      payloadBusinessId !== businessId ||
      !title ||
      !category ||
      !content ||
      versionNumber === null ||
      chunkIndex === null ||
      !UUID_REGEX.test(versionId) ||
      !UUID_REGEX.test(itemId)
    ) {
      continue;
    }

    candidates.push({
      versionId,
      itemId,
      versionNumber,
      title,
      category,
      content,
      chunkIndex,
      score: result.score,
    });
  }

  if (candidates.length === 0) return [];

  // Supabase is the authority: Qdrant results are usable only
  // when their exact knowledge version is still active.
  const versionIds = [...new Set(candidates.map((item) => item.versionId))];
  const supabase = createAdminClient();

  const { data: activeVersions, error } = await supabase
    .from("business_knowledge_versions")
    .select("id")
    .eq("business_id", businessId)
    .eq("status", "active")
    .in("id", versionIds);

  if (error) {
    throw new Error(`Could not validate published knowledge: ${error.message}`);
  }

  const activeVersionIds = new Set(
    (activeVersions ?? []).map((version) => version.id)
  );

  return candidates
    .filter((item) => activeVersionIds.has(item.versionId))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
