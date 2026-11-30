
/**
 * Configuration for splitting extracted documents into searchable chunks.
 *
 * Overlap preserves context when a paragraph or topic crosses a
 * chunk boundary.
 */
const DEFAULT_CHUNK_SIZE = 450;
const DEFAULT_CHUNK_OVERLAP = 75;

export type DocumentChunk = {
  content: string;
  chunkIndex: number;
};

/**
 * Splits extracted document text into overlapping word-based chunks.
 *
 * Each chunk receives a stable sequential index so its original
 * position can be identified during retrieval.
 */
export function chunkDocumentText(
  text: string,
  chunkSize = DEFAULT_CHUNK_SIZE,
  overlap = DEFAULT_CHUNK_OVERLAP,
): DocumentChunk[] {
  const normalizedText = text.trim();

  if (!normalizedText) {
    throw new Error("Cannot create chunks from an empty document.");
  }

  if (
    !Number.isInteger(chunkSize) ||
    !Number.isInteger(overlap) ||
    chunkSize <= 0 ||
    overlap < 0 ||
    overlap >= chunkSize
  ) {
    throw new Error("Invalid document chunking configuration.");
  }

  const words = normalizedText.split(/\s+/);
  const chunks: DocumentChunk[] = [];

  const step = chunkSize - overlap;

  for (let start = 0; start < words.length; start += step) {
    const content = words.slice(start, start + chunkSize).join(" ");

    if (!content) {
      continue;
    }

    chunks.push({
      content,
      chunkIndex: chunks.length,
    });

    if (start + chunkSize >= words.length) {
      break;
    }
  }

  return chunks;
}
