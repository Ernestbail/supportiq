import "server-only";

import { QdrantClient } from "@qdrant/js-client-rest";

/**
 * Shared Qdrant collection configuration.
 */
export const COLLECTION_NAME = "supportiq_knowledge";
export const VECTOR_SIZE = 384;

/**
 * Creates a server-side Qdrant client.
 *
 * Uses environment variables configured in .env.local
 * and Vercel production environment settings.
 */
export function getQdrantClient(): QdrantClient {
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
