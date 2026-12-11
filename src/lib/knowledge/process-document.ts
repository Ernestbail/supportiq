import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { generateKnowledgeDraftArticles } from "@/lib/ai/openai-client";
import { extractDocumentText } from "./extract-document";

const STORAGE_BUCKET = "business-knowledge";

export type ProcessDocumentInput = {
  createdBy: string;
  businessId: string;
  documentId: string;
  fileName: string;
  storagePath: string;
  mimeType: string;
  sizeBytes: number;
};

export async function processDocument(
  input: ProcessDocumentInput
): Promise<{ draftArticles: number }> {
  const supabase = createAdminClient();

  const { data: claimedDocument, error: claimError } = await supabase
    .from("business_documents")
    .update({
      status: "processing",
      error_message: null,
    })
    .eq("id", input.documentId)
    .eq("business_id", input.businessId)
    .in("status", ["uploaded", "failed", "ready"])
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
    const { data: file, error: downloadError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .download(input.storagePath);

    if (downloadError || !file) {
      throw new Error("Could not download the document from storage.");
    }

    const fileBytes = new Uint8Array(await file.arrayBuffer());

    const extractedText = await extractDocumentText(
      fileBytes,
      input.mimeType
    );

    if (!extractedText.trim()) {
      throw new Error("No readable text was found in this document.");
    }

    const articles = await generateKnowledgeDraftArticles(
      input.fileName,
      extractedText
    );

    if (articles.length === 0) {
      throw new Error(
        "The document did not contain enough information to create knowledge articles."
      );
    }

    let savedArticles = 0;

    for (const article of articles) {
      const title = article.title.trim();
      const content = article.content.trim();

      if (!title || !content || !article.itemKey.trim()) {
        continue;
      }

      const itemKey = `${input.documentId}-${article.itemKey
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 100)}`;

      const { data: item, error: itemError } = await supabase
        .from("business_knowledge_items")
        .upsert(
          {
            business_id: input.businessId,
            created_by: input.createdBy,
            item_key: itemKey,
            category: article.category,
            title,
            description: article.description.trim(),
          },
          { onConflict: "business_id,item_key" }
        )
        .select("id")
        .single();

      if (itemError || !item) {
        console.error("Knowledge article upsert failed:", itemError);
        const details = itemError
          ? [itemError.message, itemError.details, itemError.hint, itemError.code]
              .filter(Boolean)
              .join(" | ")
          : "Supabase returned no article record.";
        throw new Error(`Could not save a knowledge article: ${details}`);
      }

      // Avoid creating the same draft again if processing is retried.
      const { data: existingDraft, error: existingError } = await supabase
        .from("business_knowledge_versions")
        .select("id")
        .eq("item_id", item.id)
        .eq("business_id", input.businessId)
        .eq("source_document_id", input.documentId)
        .eq("status", "draft")
        .maybeSingle();

      if (existingError) {
        throw new Error("Could not check for an existing draft article.");
      }

      if (existingDraft) {
        savedArticles += 1;
        continue;
      }

      const { data: latestVersion, error: versionError } = await supabase
        .from("business_knowledge_versions")
        .select("version_number")
        .eq("item_id", item.id)
        .eq("business_id", input.businessId)
        .order("version_number", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (versionError) {
        throw new Error("Could not determine the article version number.");
      }

      const nextVersion = (latestVersion?.version_number ?? 0) + 1;

      const { error: insertError } = await supabase
        .from("business_knowledge_versions")
        .insert({
          item_id: item.id,
          business_id: input.businessId,
          created_by: input.createdBy,
          version_number: nextVersion,
          content,
          status: "draft",
          source_document_id: input.documentId,
          source_type: "uploaded_document",
        });

      if (insertError) {
        console.error("Knowledge version insert failed:", insertError);
        const details = [
          insertError.message,
          insertError.details,
          insertError.hint,
          insertError.code,
        ].filter(Boolean).join(" | ");
        throw new Error(`Could not save the draft article version: ${details}`);
      }

      savedArticles += 1;
    }

    if (savedArticles === 0) {
      throw new Error("No valid draft articles could be saved.");
    }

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

    return { draftArticles: savedArticles };
  } catch (error) {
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
