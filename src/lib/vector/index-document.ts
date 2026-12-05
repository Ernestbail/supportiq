import "server-only";

import { createHash } from "node:crypto";

import { chunkDocumentText } from "../knowledge/chunk-document";
import { generateEmbedding } from "./embeddings";
import { COLLECTION_NAME, getQdrantClient } from "./client";

type IndexDocumentInput = {
  businessId: string;
  documentId: string;
  fileName: string;
  text: string;
};

/**
 * Creates a deterministic UUID for each document chunk.
 *
 * Reprocessing the same document produces the same point IDs,
 * allowing Qdrant to update existing points instead of duplicating them.
 */
function createPointId(
  businessId: string,
  documentId: string,
  chunkIndex: number,
): string {
  const hash = createHash("sha256")
    .update(`${businessId}:${documentId}:${chunkIndex}`)
    .digest("hex");

  const hex = hash.slice(0, 32).split("");

  // Set UUID version 5 and RFC 4122 variant bits.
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

/**
 * Indexes an uploaded business document in Qdrant.
 *
 * Every point is tagged with its business and document IDs
 * to support tenant isolation and document-level management.
 */
export async function indexBusinessDocument(
  input: IndexDocumentInput,
): Promise<{ indexedChunks: number }> {
  const businessId = input.businessId.trim();
  const documentId = input.documentId.trim();
  const fileName = input.fileName.trim();
  const text = input.text.trim();

  if (!businessId || !documentId || !fileName || !text) {
    throw new Error(
      "Business ID, document ID, file name, and document text are required.",
    );
  }

  const chunks = chunkDocumentText(text);

  if (chunks.length === 0) {
    throw new Error("No searchable chunks were created.");
  }

  const client = getQdrantClient();

  // Generate all embeddings before changing the existing indexed data.
  const points = [];

  for (const chunk of chunks) {
    const vector = await generateEmbedding(chunk.content);

    points.push({
      id: createPointId(businessId, documentId, chunk.chunkIndex),
      vector,
      payload: {
        business_id: businessId,
        document_id: documentId,
        title: fileName,
        file_name: fileName,
        content: chunk.content,
        chunkIndex: chunk.chunkIndex,
        source: "uploaded_document",
      },
    });
  }

  // Upsert uses deterministic IDs, making repeated indexing idempotent.
  await client.upsert(COLLECTION_NAME, {
    points,
    wait: true,
  });

  return {
    indexedChunks: points.length,
  };
}
