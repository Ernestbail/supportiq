import { env, pipeline } from "@huggingface/transformers";

// Use a writable model cache in Vercel serverless environments.
env.cacheDir = process.env.VERCEL
  ? "/tmp/supportiq-hf-cache"
  : ".cache";

const MODEL_NAME = "onnx-community/all-MiniLM-L6-v2-ONNX";
const VECTOR_SIZE = 384;

type EmbeddingOutput = {
  dims: number[];
  data: ArrayLike<number>;
};

type EmbeddingExtractor = (
  text: string,
  options: {
    pooling: "mean";
    normalize: true;
  },
) => Promise<EmbeddingOutput>;

// Share one loaded model between embedding requests in this process.
let extractorPromise: Promise<EmbeddingExtractor> | null = null;

/**
 * Loads the MiniLM feature-extraction model once.
 *
 * If loading fails, clear the cached promise so a later request
 * can retry instead of reusing a permanently rejected promise.
 */
async function getEmbeddingExtractor(): Promise<EmbeddingExtractor> {
  if (!extractorPromise) {
    extractorPromise = (pipeline(
      "feature-extraction",
      MODEL_NAME,
    ) as unknown as Promise<EmbeddingExtractor>).catch((error) => {
      extractorPromise = null;
      throw error;
    });
  }

  return extractorPromise;
}

/**
 * Converts text into a normalized 384-dimensional MiniLM vector.
 *
 * The same function should be used when indexing documents and
 * embedding customer questions for semantic search.
 */
export async function generateEmbedding(text: string): Promise<number[]> {
  const cleanedText = text.trim();

  if (!cleanedText) {
    throw new Error("Cannot generate an embedding from empty text.");
  }

  const extractor = await getEmbeddingExtractor();

  const output = await extractor(cleanedText, {
    pooling: "mean",
    normalize: true,
  });

  const dimensions = output.dims[output.dims.length - 1];

  if (dimensions !== VECTOR_SIZE) {
    throw new Error(
      `Expected ${VECTOR_SIZE} embedding dimensions, received ${dimensions}.`,
    );
  }

  const vector = Array.from(output.data, Number);

  if (
    vector.length !== VECTOR_SIZE ||
    vector.some((value) => !Number.isFinite(value))
  ) {
    throw new Error("The embedding model returned an invalid vector.");
  }

  return vector;
}
