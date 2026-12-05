
"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

type KnowledgeDocument = {
  id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  status: "uploaded" | "processing" | "ready" | "failed";
  created_at: string;
};

type KnowledgeBaseProps = {
  businessId: string;
};

const MAX_FILE_SIZE = 10 * 1024 * 1024;

const MIME_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  md: "text/markdown",
};

/**
 * Manages documents belonging to one authenticated business workspace.
 * Files are uploaded directly to private Supabase Storage using a
 * temporary signed upload token issued by our server.
 */
export default function KnowledgeBaseClient({
  businessId,
}: KnowledgeBaseProps) {
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const supabase = createClient();

  /**
   * Load only this workspace's document records.
   * Supabase RLS independently verifies membership.
   */
  async function loadDocuments() {
    setLoading(true);
    setError("");

    const { data, error: queryError } = await supabase
      .from("business_documents")
      .select("id, file_name, mime_type, size_bytes, status, created_at")
      .eq("business_id", businessId)
      .order("created_at", { ascending: false });

    if (queryError) {
      setError("Unable to load your knowledge documents.");
    } else {
      setDocuments((data ?? []) as KnowledgeDocument[]);
    }

    setLoading(false);
  }

  useEffect(() => {
    void loadDocuments();
  }, [businessId]);

  /**
   * Upload one supported document through the signed-upload workflow.
   */
  async function handleUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    // Allow selecting the same file again after an upload attempt.
    event.target.value = "";

    if (!file) return;

    setError("");
    setMessage("");

    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    const mimeType = MIME_TYPES[extension];

    if (!mimeType) {
      setError("Choose a PDF, DOCX, TXT, or Markdown document.");
      return;
    }

    if (file.size <= 0 || file.size > MAX_FILE_SIZE) {
      setError("The document must be between 1 byte and 10 MB.");
      return;
    }

    setUploading(true);

    try {
      setMessage("Preparing secure upload...");

      // Ask the server to verify permissions and issue a signed token.
      const authorizationResponse = await fetch(
        "/api/knowledge/upload-url",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            businessId,
            fileName: file.name,
            mimeType,
            sizeBytes: file.size,
          }),
        },
      );

      const authorization = await authorizationResponse.json();

      if (!authorizationResponse.ok) {
        throw new Error(authorization.error ?? "Could not prepare upload.");
      }

      setMessage("Uploading document securely...");

      // Send the file directly to private Supabase Storage.
      const { error: storageError } = await supabase.storage
        .from("business-knowledge")
        .uploadToSignedUrl(
          authorization.storagePath,
          authorization.token,
          file,
          { contentType: mimeType },
        );

      if (storageError) {
        throw new Error(storageError.message);
      }

      setMessage("Registering document...");

      // Register the uploaded file in the business document table.
      const completionResponse = await fetch("/api/knowledge/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessId,
          documentId: authorization.documentId,
          storagePath: authorization.storagePath,
          fileName: authorization.fileName,
          mimeType,
          sizeBytes: file.size,
        }),
      });

      const completion = await completionResponse.json();

      if (!completionResponse.ok) {
        throw new Error(completion.error ?? "Document registration failed.");
      }

     
      // Start document processing after successful registration.
      setMessage("Processing document and generating embeddings...");

      const processingResponse = await fetch("/api/knowledge/process", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessId,
          documentId: authorization.documentId,
        }),
      });

      const processing = await processingResponse.json();

      if (!processingResponse.ok) {
        throw new Error(
          processing.error ?? "Document processing failed."
        );
      }

      setMessage(
        `Document processed successfully. ${processing.indexedChunks} chunks indexed.`
      );

      await loadDocuments();

    } catch (uploadError) {
      setError(
        uploadError instanceof Error
          ? uploadError.message
          : "The document upload failed.",
      );
      setMessage("");
    } finally {
      setUploading(false);
    }
  }

  function formatFileSize(bytes: number) {
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  }

  return (
    <div className="space-y-6 p-6">
      <div>
        <h2 className="text-2xl font-semibold">Knowledge Base</h2>
        <p className="mt-2 text-sm text-slate-400">
          Upload business documents to provide your AI assistant with
          relevant company knowledge.
        </p>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900 p-6">
        <h3 className="font-semibold">Upload a document</h3>

        <p className="mt-2 text-sm text-slate-400">
          Supported formats: PDF, DOCX, TXT and Markdown. Maximum size: 10 MB.
        </p>

        <label className="mt-5 inline-flex cursor-pointer rounded-lg bg-blue-600 px-5 py-3 text-sm font-medium hover:bg-blue-500">
          {uploading ? "Uploading..." : "Choose document"}
          <input
            type="file"
            accept=".pdf,.docx,.txt,.md"
            disabled={uploading}
            onChange={handleUpload}
            className="hidden"
          />
        </label>

        {message && (
          <p className="mt-4 text-sm text-green-400" role="status">
            {message}
          </p>
        )}

        {error && (
          <p className="mt-4 text-sm text-red-400" role="alert">
            {error}
          </p>
        )}
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900 p-6">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">Your documents</h3>

          <button
            type="button"
            onClick={() => void loadDocuments()}
            disabled={loading || uploading}
            className="text-sm text-blue-400 hover:text-blue-300 disabled:opacity-50"
          >
            Refresh
          </button>
        </div>

        {loading ? (
          <p className="mt-5 text-sm text-slate-400">
            Loading documents...
          </p>
        ) : documents.length === 0 ? (
          <p className="mt-5 text-sm text-slate-400">
            No documents uploaded yet.
          </p>
        ) : (
          <div className="mt-5 divide-y divide-slate-800">
            {documents.map((document) => (
              <div
                key={document.id}
                className="flex flex-wrap items-center justify-between gap-3 py-4"
              >
                <div>
                  <p className="font-medium">{document.file_name}</p>
                  <p className="mt-1 text-xs text-slate-400">
                    {formatFileSize(document.size_bytes)} ·{" "}
                    {new Date(document.created_at).toLocaleDateString()}
                  </p>
                </div>

                <span className="rounded-full bg-slate-800 px-3 py-1 text-xs text-slate-300">
                  {document.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
