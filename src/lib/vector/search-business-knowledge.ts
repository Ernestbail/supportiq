import "server-only";

import { generateEmbedding } from "./embeddings";
import { COLLECTION_NAME, getQdrantClient } from "./client";

export type BusinessKnowledgeMatch = {
  documentId: string;
  title: string;
  content: string;
  chunkIndex: number;
  score: number;
};

/**
 * Searches uploaded documents belonging to one business.
 *
 * Every search is restricted by business_id.
 * Demo policies and other businesses' documents are excluded.
 */
export async function searchBusinessKnowledge(
  question: string,
  businessId: string,
  limit = 5,
): Promise<BusinessKnowledgeMatch[]> {
  const cleanedBusinessId = businessId.trim();
  const cleanedQuestion = question.trim();

  if (!cleanedBusinessId) {
    throw new Error("A business ID is required for knowledge retrieval.");
  }

  if (!cleanedQuestion) {
    return [];
  }

  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new Error("Search limit must be an integer between 1 and 20.");
  }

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
        {
          key: "source",
          match: { value: "uploaded_document" },
        },
      ],
    },
    limit,
    with_payload: true,
  });

  return results.points.flatMap((point) => {
    const payload = point.payload;

    if (
      !payload ||
      payload.business_id !== cleanedBusinessId ||
      payload.source !== "uploaded_document" ||
      typeof payload.document_id !== "string" ||
      typeof payload.title !== "string" ||
      typeof payload.content !== "string" ||
      !Number.isInteger(payload.chunkIndex)
    ) {
      return [];
    }

    return [
      {
        documentId: payload.document_id,
        title: payload.title,
        content: payload.content,
        chunkIndex: payload.chunkIndex as number,
        score: point.score,
      },
    ];
  });
}
