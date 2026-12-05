
import { NextRequest, NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { processDocument } from "@/lib/knowledge/process-document";


const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ALLOWED_ROLES = ["owner", "admin", "agent"];

export async function POST(request: NextRequest) {
  try {
    // 1. Authenticate the user.
    const supabase = await createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: "You must be signed in to process documents." },
        { status: 401 }
      );
    }

    // 2. Validate the request body.
    let body: { businessId?: unknown; documentId?: unknown };

    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid request body." },
        { status: 400 }
      );
    }

    const { businessId, documentId } = body;

    if (
      typeof businessId !== "string" ||
      !UUID_REGEX.test(businessId) ||
      typeof documentId !== "string" ||
      !UUID_REGEX.test(documentId)
    ) {
      return NextResponse.json(
        { error: "Valid business and document IDs are required." },
        { status: 400 }
      );
    }

    // 3. Verify the user's membership and role in this business.
    const { data: membership, error: membershipError } = await supabase
      .from("business_members")
      .select("role")
      .eq("business_id", businessId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (membershipError) {
      console.error("Membership lookup failed:", membershipError);

      return NextResponse.json(
        { error: "Could not verify business access." },
        { status: 500 }
      );
    }

    if (!membership || !ALLOWED_ROLES.includes(membership.role)) {
      return NextResponse.json(
        { error: "You do not have permission to process documents." },
        { status: 403 }
      );
    }

    // 4. Retrieve trusted document metadata from the database.
    // Do not accept storage paths or file details from the browser.
    const { data: document, error: documentError } = await supabase
      .from("business_documents")
      .select(
        "id, business_id, file_name, storage_path, mime_type, size_bytes, status"
      )
      .eq("id", documentId)
      .eq("business_id", businessId)
      .maybeSingle();

    if (documentError) {
      console.error("Document lookup failed:", documentError);

      return NextResponse.json(
        { error: "Could not retrieve document information." },
        { status: 500 }
      );
    }

    if (!document) {
      return NextResponse.json(
        { error: "Document not found." },
        { status: 404 }
      );
    }

    // 5. Check that the stored path belongs to this business and document.
    const expectedStoragePath =
      `${businessId}/${documentId}/${document.file_name}`;

    if (document.storage_path !== expectedStoragePath) {
      return NextResponse.json(
        { error: "Document storage information is invalid." },
        { status: 400 }
      );
    }

    if (
      typeof document.size_bytes !== "number" ||
      document.size_bytes <= 0
    ) {
      return NextResponse.json(
        { error: "Document size information is invalid." },
        { status: 400 }
      );
    }

    // 6. Handle documents that have already been processed or are busy.
    if (document.status === "ready") {
      return NextResponse.json({
        success: true,
        message: "This document has already been processed.",
        indexedChunks: 0,
        alreadyProcessed: true,
      });
    }

    if (document.status === "processing") {
      return NextResponse.json(
        { error: "This document is already being processed." },
        { status: 409 }
      );
    }

    if (!["uploaded", "failed"].includes(document.status)) {
      return NextResponse.json(
        { error: "This document cannot be processed in its current state." },
        { status: 409 }
      );
    }

    // 7. Process the document using trusted database metadata.
    const result = await processDocument({
      businessId: document.business_id,
      documentId: document.id,
      fileName: document.file_name,
      storagePath: document.storage_path,
      mimeType: document.mime_type,
      sizeBytes: document.size_bytes,
    });

    return NextResponse.json({
      success: true,
      message: "Document processed successfully.",
      indexedChunks: result.indexedChunks,
    });
  } catch (error) {
    console.error("Document processing failed:", error);

    return NextResponse.json(
      { error: "Document processing failed. Please try again." },
      { status: 500 }
    );
  }
}

