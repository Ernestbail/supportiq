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

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Registers a document after its direct upload to private Supabase Storage.
 *
 * The server verifies the user's workspace permissions and checks the
 * actual stored object's metadata before creating the database record.
 */
export async function POST(request: Request) {
  const supabase = await createClient();

  // Authenticate the user again; the upload token alone is not sufficient.
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: "You must be signed in to complete an upload." },
      { status: 401 },
    );
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid completion request." },
      { status: 400 },
    );
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { error: "Invalid completion request." },
      { status: 400 },
    );
  }

  const {
    businessId,
    documentId,
    storagePath,
    fileName,
    mimeType,
    sizeBytes,
  } = body as {
    businessId?: unknown;
    documentId?: unknown;
    storagePath?: unknown;
    fileName?: unknown;
    mimeType?: unknown;
    sizeBytes?: unknown;
  };

  // Validate all identifiers and metadata before accessing Storage.
  if (
    typeof businessId !== "string" ||
    !UUID_PATTERN.test(businessId) ||
    typeof documentId !== "string" ||
    !UUID_PATTERN.test(documentId)
  ) {
    return NextResponse.json(
      { error: "Invalid business or document identifier." },
      { status: 400 },
    );
  }

  if (
    typeof fileName !== "string" ||
    fileName.length < 1 ||
    fileName.length > 255 ||
    fileName !== fileName.split(/[\\/]/).pop() ||
    /[^a-zA-Z0-9._ -]/.test(fileName)
  ) {
    return NextResponse.json(
      { error: "Invalid document filename." },
      { status: 400 },
    );
  }

  if (
    typeof mimeType !== "string" ||
    !SUPPORTED_DOCUMENT_TYPES.includes(
      mimeType as (typeof SUPPORTED_DOCUMENT_TYPES)[number],
    ) ||
    !fileName.toLowerCase().endsWith(MIME_EXTENSIONS[mimeType])
  ) {
    return NextResponse.json(
      { error: "Unsupported document format or extension." },
      { status: 415 },
    );
  }

  if (
    typeof sizeBytes !== "number" ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes <= 0 ||
    sizeBytes > MAX_FILE_SIZE
  ) {
    return NextResponse.json(
      { error: "The document must be between 1 byte and 10 MB." },
      { status: 413 },
    );
  }

  // Require the exact tenant/document/file path convention.
  const expectedStoragePath =
    `${businessId}/${documentId}/${fileName}`;

  if (
    typeof storagePath !== "string" ||
    storagePath !== expectedStoragePath
  ) {
    return NextResponse.json(
      { error: "The document storage path is invalid." },
      { status: 400 },
    );
  }

  // Verify that the authenticated user belongs to this workspace.
  const { data: membership, error: membershipError } = await supabase
    .from("business_members")
    .select("business_id, role")
    .eq("business_id", businessId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (membershipError) {
    console.error("Document completion permission check failed.");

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
      { error: "You do not have permission to register documents." },
      { status: 403 },
    );
  }

  // Retrieve the actual stored object's metadata.
  const { data: storedFile, error: storageError } = await supabase.storage
    .from(BUCKET_NAME)
    .info(storagePath);

  if (storageError || !storedFile) {
    console.error(
      "Uploaded document verification failed:",
      storageError?.message,
    );

    return NextResponse.json(
      { error: "The uploaded document could not be verified." },
      { status: 400 },
    );
  }

  // Never trust file size or MIME information supplied by the browser.
  if (
    storedFile.bucketId !== BUCKET_NAME ||
    storedFile.name !== fileName ||
    storedFile.size !== sizeBytes ||
    storedFile.contentType !== mimeType
  ) {
    return NextResponse.json(
      {
        error:
          "The uploaded file does not match its declared size or format.",
      },
      { status: 400 },
    );
  }

  // Register the verified file using the authenticated user's identity.
  const { data: document, error: insertError } = await supabase
    .from("business_documents")
    .insert({
      id: documentId,
      business_id: businessId,
      file_name: fileName,
      storage_path: storagePath,
      mime_type: mimeType,
      size_bytes: sizeBytes,
      status: "uploaded",
      created_by: user.id,
    })
    .select(
      "id, business_id, file_name, storage_path, mime_type, size_bytes, status, created_at",
    )
    .single();

  if (insertError || !document) {
    console.error(
      "Document metadata registration failed:",
      insertError?.code,
    );

    return NextResponse.json(
      {
        error:
          "The upload succeeded, but its document record could not be registered. Contact an administrator before retrying.",
      },
      { status: 500 },
    );
  }

  return NextResponse.json(
    {
      message: "Document uploaded and registered successfully.",
      document,
    },
    { status: 201 },
  );
}
