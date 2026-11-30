import { QdrantClient } from "@qdrant/js-client-rest";
import { generateEmbedding } from "./embeddings";

const COLLECTION_NAME = "supportiq_knowledge";

type PolicyCategory =
  | "refund"
  | "account"
  | "subscription"
  | "technical";

type PolicyPayload = {
  business_id: string;
  policyId: string;
  title: string;
  category: PolicyCategory;
  content: string;
  chunkIndex: number;
};

export type PolicySearchMatch = {
  policyId: string;
  title: string;
  category: PolicyCategory;
  content: string;
  chunkIndex: number;
  score: number;
};

/**
 * Creates a Qdrant client using the server-side environment variables.
 */
function getQdrantClient() {
  const url = process.env.QDRANT_URL;
  const apiKey = process.env.QDRANT_API_KEY;

  if (!url || !apiKey) {
    throw new Error(
      "Qdrant configuration is missing. Check QDRANT_URL and QDRANT_API_KEY.",
    );
  }

  return new QdrantClient({
    url,
    apiKey,
  });
}

/**
 * Searches the authenticated business workspace's knowledge base.
 *
 * Every search is restricted by business_id to prevent one business
 * from retrieving another business's knowledge.
 */
export async function searchKnowledgeBase(
  question: string,
  businessId: string,
  limit = 3,
): Promise<PolicySearchMatch[]> {
  const cleanedBusinessId = businessId.trim();

  // Never perform an unscoped knowledge search.
  if (!cleanedBusinessId) {
    throw new Error("A business ID is required for knowledge retrieval.");
  }

  const cleanedQuestion = question.trim();

  if (!cleanedQuestion) {
    return [];
  }

  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new Error("Search limit must be an integer between 1 and 20.");
  }

  // Use the shared embedding implementation for consistent vectors.
  const vector = await generateEmbedding(cleanedQuestion);

  const client = getQdrantClient();

  const results = await client.query(COLLECTION_NAME, {
    query: vector,
    filter: {
      must: [
        {
          key: "business_id",
          match: { value: cleanedBusinessId },
        },
      ],
    },
    limit,
    with_payload: true,
  });

  return results.points.flatMap((point) => {
    const payload = point.payload as unknown as
      | PolicyPayload
      | null;

    // Ignore incomplete or incorrectly scoped vector records.
    if (
      !payload ||
      payload.business_id !== cleanedBusinessId ||
      typeof payload.policyId !== "string" ||
      typeof payload.title !== "string" ||
      typeof payload.content !== "string" ||
      !Number.isInteger(payload.chunkIndex) ||
      !["refund", "account", "subscription", "technical"].includes(
        payload.category,
      )
    ) {
      return [];
    }

    return [
      {
        policyId: payload.policyId,
        title: payload.title,
        category: payload.category,
        content: payload.content,
        chunkIndex: payload.chunkIndex,
        score: point.score,
      },
    ];
  });
}
