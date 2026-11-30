
import { QdrantClient } from "@qdrant/js-client-rest";

const COLLECTION_NAME = "supportiq_knowledge";
const VECTOR_SIZE = 384;

/**
 * Creates the knowledge collection when it does not exist
 * and ensures the payload indexes required for tenant isolation
 * and document-level management are available.
 */
async function createCollection() {
  const url = process.env.QDRANT_URL;
  const apiKey = process.env.QDRANT_API_KEY;

  if (!url || !apiKey) {
    throw new Error("Missing Qdrant environment variables.");
  }

  const client = new QdrantClient({ url, apiKey });

  try {
    const existing = await client.getCollections();

    const alreadyExists = existing.collections.some(
      (collection) => collection.name === COLLECTION_NAME,
    );

    if (!alreadyExists) {
      await client.createCollection(COLLECTION_NAME, {
        vectors: {
          size: VECTOR_SIZE,
          distance: "Cosine",
        },
      });

      console.log(`Collection "${COLLECTION_NAME}" created.`);
    } else {
      console.log(`Collection "${COLLECTION_NAME}" already exists.`);
    }

    // Ensure indexes used by business-scoped and document-scoped queries.
    const requiredIndexes = ["business_id", "document_id"];
    const details = await client.getCollection(COLLECTION_NAME);
    const payloadSchema = details.payload_schema ?? {};

    for (const fieldName of requiredIndexes) {
      if (!(fieldName in payloadSchema)) {
        await client.createPayloadIndex(COLLECTION_NAME, {
          field_name: fieldName,
          field_schema: "keyword",
          wait: true,
        });

        console.log(`Created ${fieldName} payload index.`);
      } else {
        console.log(`${fieldName} payload index already exists.`);
      }
    }

    console.log("Vector configuration:", details.config.params.vectors);
    console.log("Qdrant collection setup completed.");
  } catch (error) {
    console.error("Collection setup failed.");

    if (error instanceof Error) {
      console.error(error.message);
    }

    process.exitCode = 1;
  }
}

createCollection();
