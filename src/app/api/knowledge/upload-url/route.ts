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
 * Sanitizes a filename and ensures its extension matches
 * the declared document format.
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

  return safeName || null;
}

/**
 * Creates a temporary, single-file upload authorization
 * for an authenticated business workspace.
 */
export async function POST(request: Request) {
  const supabase = await createClient();

  // Confirm that the request belongs to an authenticated user.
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

  // Read and validate the requested upload information.
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid upload request." },
      { status: 400 },
    );
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { error: "Invalid upload request." },
      { status: 400 },
    );
  }

  const { businessId, fileName, mimeType, sizeBytes } = body as {
    businessId?: unknown;
    fileName?: unknown;
    mimeType?: unknown;
    sizeBytes?: unknown;
  };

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

  if (
    typeof fileName !== "string" ||
    typeof mimeType !== "string" ||
    typeof sizeBytes !== "number" ||
    !Number.isSafeInteger(sizeBytes)
  ) {
    return NextResponse.json(
      { error: "Invalid document information." },
      { status: 400 },
    );
  }

  if (sizeBytes <= 0 || sizeBytes > MAX_FILE_SIZE) {
    return NextResponse.json(
      { error: "Documents must be between 1 byte and 10 MB." },
      { status: 413 },
    );
  }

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

  const safeFileName = sanitizeFileName(fileName, mimeType);

  if (!safeFileName) {
    return NextResponse.json(
      { error: "The filename or file extension is invalid." },
      { status: 400 },
    );
  }

  // Verify that this user belongs to the requested workspace.
  const { data: membership, error: membershipError } = await supabase
    .from("business_members")
    .select("business_id, role")
    .eq("business_id", businessId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (membershipError) {
    console.error("Upload permission check failed:", membershipError.code);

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

  // Give this document a unique, tenant-specific storage path.
  const documentId = randomUUID();
  const storagePath = `${businessId}/${documentId}/${safeFileName}`;

  // Generate a signed upload authorization.
  const { data: signedUpload, error: signedUploadError } =
    await supabase.storage
      .from(BUCKET_NAME)
      .createSignedUploadUrl(storagePath, {
        upsert: false,
      });

  if (signedUploadError) {
    console.error(
      "Signed upload URL creation failed:",
      signedUploadError.message,
    );

    return NextResponse.json(
      { error: "Unable to prepare the document upload." },
      { status: 500 },
    );
  }

  return NextResponse.json(
    {
      documentId,
      storagePath: signedUpload.path,
      token: signedUpload.token,
      fileName: safeFileName,
      mimeType,
      sizeBytes,
    },
    { status: 200 },
  );
}
