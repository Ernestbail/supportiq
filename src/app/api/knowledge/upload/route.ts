import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { SUPPORTED_DOCUMENT_TYPES } from "@/lib/knowledge/extract-document";

const BUCKET_NAME = "business-knowledge";
const MAX_FILE_SIZE = 10 * 1024 * 1024;

const MIME_EXTENSIONS: Record<string, string> = {
  "application/pdf": ".pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    ".docx",
  "text/plain": ".txt",
  "text/markdown": ".md",
};

/**
 * Confirms that the file's initial bytes match its declared format.
 * This is an additional check, not a replacement for safe extraction.
 */
function hasValidFileSignature(
  bytes: Uint8Array,
  mimeType: string,
): boolean {
  switch (mimeType) {
    case "application/pdf":
      return new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-";

    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      return (
        bytes.length >= 4 &&
        bytes[0] === 0x50 &&
        bytes[1] === 0x4b &&
        bytes[2] === 0x03 &&
        bytes[3] === 0x04
      );

    case "text/plain":
    case "text/markdown":
      try {
        const text = new TextDecoder("utf-8", {
          fatal: true,
        }).decode(bytes);

        return !text.includes("\0");
      } catch {
        return false;
      }

    default:
      return false;
  }
}

/**
 * Removes path components and unsafe filename characters.
 * The original extension must match the accepted MIME type.
 */
function sanitizeFileName(
  originalName: string,
  mimeType: string,
): string | null {
  const baseName = originalName.split(/[\\/]/).pop()?.trim() ?? "";

  if (!baseName || baseName.length > 255) {
    return null;
  }

  const expectedExtension = MIME_EXTENSIONS[mimeType];
  const actualExtension = baseName
    .slice(baseName.lastIndexOf("."))
    .toLowerCase();

  if (!expectedExtension || actualExtension !== expectedExtension) {
    return null;
  }

  const safeName = baseName
    .normalize("NFKC")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/[^a-zA-Z0-9._ -]/g, "_")
    .trim();

  return safeName.length > 0 ? safeName : null;
}

/**
 * Uploads a document to the authenticated business's private
 * knowledge bucket and registers its metadata.
 */
export async function POST(request: Request) {
  const supabase = await createClient();

  // Verify the current Supabase session.
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: "You must be signed in to upload documents." },
      { status: 401 },
    );
  }

  // Read the multipart form.
  let formData: FormData;

  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Invalid multipart upload request." },
      { status: 400 },
    );
  }

  const businessId = formData.get("businessId");
  const file = formData.get("file");

  if (
    typeof businessId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      businessId,
    )
  ) {
    return NextResponse.json(
      { error: "A valid business workspace ID is required." },
      { status: 400 },
    );
  }

  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: "Please select a document to upload." },
      { status: 400 },
    );
  }

  // Confirm the user is a member with permission to upload.
  const { data: membership, error: membershipError } = await supabase
    .from("business_members")
    .select("business_id, role")
    .eq("business_id", businessId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (membershipError) {
    console.error("Document membership check failed:", membershipError.code);

    return NextResponse.json(
      { error: "Unable to verify workspace permissions." },
      { status: 500 },
    );
  }

  if (!membership) {
    return NextResponse.json(
      { error: "You do not belong to this business workspace." },
      { status: 403 },
    );
  }

  if (!["owner", "admin", "agent"].includes(membership.role)) {
    return NextResponse.json(
      { error: "You do not have permission to upload documents." },
      { status: 403 },
    );
  }

  // Validate file size before reading its contents.
  if (file.size === 0) {
    return NextResponse.json(
      { error: "The selected document is empty." },
      { status: 400 },
    );
  }

  if (file.size > MAX_FILE_SIZE) {
    return NextResponse.json(
      { error: "Documents cannot exceed 10 MB." },
      { status: 413 },
    );
  }

  const mimeType = file.type;

  if (
    !SUPPORTED_DOCUMENT_TYPES.includes(
      mimeType as (typeof SUPPORTED_DOCUMENT_TYPES)[number],
    )
  ) {
    return NextResponse.json(
      { error: "Only PDF, DOCX, TXT and Markdown files are supported." },
      { status: 415 },
    );
  }

  const fileName = sanitizeFileName(file.name, mimeType);

  if (!fileName) {
    return NextResponse.json(
      { error: "The filename or file extension is invalid." },
      { status: 400 },
    );
  }

  // Inspect the actual bytes rather than trusting the MIME header.
  const fileBytes = new Uint8Array(await file.arrayBuffer());

  if (!hasValidFileSignature(fileBytes, mimeType)) {
    return NextResponse.json(
      { error: "The file contents do not match the declared file type." },
      { status: 400 },
    );
  }

  // Generate an independent ID for each uploaded document.
  const documentId = randomUUID();
  const storagePath = `${businessId}/${documentId}/${fileName}`;

  // Upload into the private bucket.
  const { error: uploadError } = await supabase.storage
    .from(BUCKET_NAME)
    .upload(storagePath, file, {
      contentType: mimeType,
      upsert: false,
    });

  if (uploadError) {
    console.error("Knowledge document upload failed:", uploadError.message);

    return NextResponse.json(
      { error: "Unable to upload the document to storage." },
      { status: 500 },
    );
  }

  // Register metadata only after the storage upload succeeds.
  const { data: document, error: insertError } = await supabase
    .from("business_documents")
    .insert({
      id: documentId,
      business_id: businessId,
      file_name: fileName,
      storage_path: storagePath,
      mime_type: mimeType,
      size_bytes: file.size,
      created_by: user.id,
      status: "uploaded",
    })
    .select(
      "id, business_id, file_name, mime_type, size_bytes, status, created_at",
    )
    .single();

  if (insertError) {
    console.error("Document metadata registration failed:", insertError.code);

    // Avoid leaving an unregistered file in private storage.
    const { error: cleanupError } = await supabase.storage
      .from(BUCKET_NAME)
      .remove([storagePath]);

    if (cleanupError) {
      console.error(
        "Document storage cleanup failed:",
        cleanupError.message,
      );
    }

    return NextResponse.json(
      { error: "The document was uploaded but could not be registered." },
      { status: 500 },
    );
  }

  return NextResponse.json(
    {
      message: "Document uploaded successfully.",
      document,
    },
    { status: 201 },
  );
}
