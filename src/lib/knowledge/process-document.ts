
import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { extractDocumentText } from "./extract-document";
import { indexBusinessDocument } from "@/lib/vector/index-document";

const STORAGE_BUCKET = "business-knowledge";

export type ProcessDocumentInput = {
  businessId: string;
  documentId: string;
  fileName: string;
  storagePath: string;
  mimeType: string;
  sizeBytes: number;
};

export async function processDocument(
  input: ProcessDocumentInput
): Promise<{ indexedChunks: number }> {
  const supabase = createAdminClient();

  // Atomically claim documents that are uploaded or eligible for retry.
  // This prevents two requests from processing the same document together.
  const { data: claimedDocument, error: claimError } = await supabase
    .from("business_documents")
    .update({
      status: "processing",
      error_message: null,
    })
    .eq("id", input.documentId)
    .eq("business_id", input.businessId)
    .in("status", ["uploaded", "failed"])
    .select("id")
    .maybeSingle();

  if (claimError) {
    throw new Error("Could not start document processing.");
  }

  if (!claimedDocument) {
    throw new Error(
      "This document is already processing, already ready, or unavailable."
    );
  }

  try {
    // Download the document from the private Supabase Storage bucket.
    const { data: file, error: downloadError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .download(input.storagePath);

    if (downloadError || !file) {
      throw new Error("Could not download the document from storage.");
    }

    // Convert the downloaded file into bytes for the extraction utility.
    const fileBytes = new Uint8Array(await file.arrayBuffer());

    // Extract readable text from PDF, DOCX, TXT, or Markdown.
    const extractedText = await extractDocumentText(
      fileBytes,
      input.mimeType
    );

    if (!extractedText.trim()) {
      throw new Error("No readable text was found in this document.");
    }

    // Generate embeddings and save the document chunks in Qdrant.
    const result = await indexBusinessDocument({
      businessId: input.businessId,
      documentId: input.documentId,
      fileName: input.fileName,
      text: extractedText,
    });

    if (result.indexedChunks === 0) {
      throw new Error("No document chunks were indexed.");
    }

    // Confirm the database actually changed the document to ready.
    const { data: readyDocument, error: readyError } = await supabase
      .from("business_documents")
      .update({
        status: "ready",
        error_message: null,
        processed_at: new Date().toISOString(),
      })
      .eq("id", input.documentId)
      .eq("business_id", input.businessId)
      .eq("status", "processing")
      .select("id")
      .maybeSingle();

    if (readyError || !readyDocument) {
      throw new Error("Could not confirm the document is ready.");
    }

    return result;
  } catch (error) {
    // Record failure so the document can be retried.
    const message =
      error instanceof Error
        ? error.message.slice(0, 500)
        : "An unexpected processing error occurred.";

    await supabase
      .from("business_documents")
      .update({
        status: "failed",
        error_message: message,
      })
      .eq("id", input.documentId)
      .eq("business_id", input.businessId)
      .eq("status", "processing");

    throw error;
  }
}

