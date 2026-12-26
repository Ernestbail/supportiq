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

  if (!url) {
    throw new Error("QDRANT_URL is missing.");
  }

  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    throw new Error("QDRANT_URL must be a valid URL.");
  }

  const isLocalhost = ["localhost", "127.0.0.1", "::1"].includes(hostname);

  if (!apiKey && !isLocalhost) {
    throw new Error(
      "QDRANT_API_KEY is required for non-local Qdrant connections.",
    );
  }

  return new QdrantClient({
    url,
    ...(apiKey ? { apiKey } : {}),
  });
}
