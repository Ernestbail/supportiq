
import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";

const ALLOWED_INDUSTRIES = [
  "beauty",
  "insurance",
  "real_estate",
  "dental",
  "ecommerce",
  "property_management",
  "other",
] as const;

/**
 * Creates a business workspace for an authenticated user.
 *
 * The database trigger automatically creates:
 * - The owner's business membership.
 * - The default business settings.
 */
export async function POST(request: Request) {
  const supabase = await createClient();

  // 1. Verify the authenticated user.
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: "You must be signed in." },
      { status: 401 }
    );
  }

  // 2. Inspect verified JWT claims for authorization diagnostics.
  const { data: verifiedToken, error: claimsError } =
    await supabase.auth.getClaims();

  const jwtSubject =
    typeof verifiedToken?.claims?.sub === "string"
      ? verifiedToken.claims.sub
      : null;

  const jwtRole =
    typeof verifiedToken?.claims?.role === "string"
      ? verifiedToken.claims.role
      : null;

  const authDiagnostics = {
    userId: user.id,
    jwtSubject,
    jwtRole,
    claimsError: claimsError?.message ?? null,
    identityMatches: jwtSubject === user.id,
  };

  // 3. Inspect the authentication context seen by PostgreSQL.
  const {
    data: databaseAuthContext,
    error: databaseAuthError,
  } = await supabase.rpc("debug_auth_context");

  // 4. Parse and validate the request body.
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid request body." },
      { status: 400 }
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { error: "Invalid business details." },
      { status: 400 }
    );
  }

  const input = body as Record<string, unknown>;

  const name = typeof input.name === "string" ? input.name.trim() : "";
  const slug = typeof input.slug === "string" ? input.slug.trim() : "";
  const industry =
    typeof input.industry === "string" ? input.industry : "";

  // Validate business name.
  if (name.length < 2 || name.length > 120) {
    return NextResponse.json(
      { error: "Business name must be between 2 and 120 characters." },
      { status: 400 }
    );
  }

  // Validate workspace URL slug.
  if (
    slug.length < 3 ||
    slug.length > 60 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)
  ) {
    return NextResponse.json(
      { error: "Choose a valid workspace URL slug." },
      { status: 400 }
    );
  }

  // Validate supported business industry.
  if (
    !ALLOWED_INDUSTRIES.includes(
      industry as (typeof ALLOWED_INDUSTRIES)[number]
    )
  ) {
    return NextResponse.json(
      { error: "Choose a supported industry." },
      { status: 400 }
    );
  }

  // 5. Prevent users who already have a workspace from creating another.
  const { data: existingMembership, error: membershipError } =
    await supabase
      .from("business_members")
      .select("business_id")
      .eq("user_id", user.id)
      .limit(1)
      .maybeSingle();

  if (membershipError) {
    console.error("Workspace membership lookup failed:", {
      code: membershipError.code,
      message: membershipError.message,
      details: membershipError.details,
      hint: membershipError.hint,
    });

    return NextResponse.json(
      { error: "Unable to verify workspace membership." },
      { status: 500 }
    );
  }

  if (existingMembership) {
    return NextResponse.json(
      { error: "You already belong to a business workspace." },
      { status: 409 }
    );
  }

  // 6. Insert the business without requesting the inserted row.
  // The database trigger creates the owner membership and default settings.
  const { error: insertError } = await supabase
    .from("businesses")
    .insert({
      name,
      slug,
      industry,
      owner_user_id: user.id,
    });

  if (insertError) {
    console.error("Business creation failed:", {
      code: insertError.code,
      message: insertError.message,
      details: insertError.details,
      hint: insertError.hint,
      authDiagnostics,
      databaseAuthContext,
      databaseAuthError: databaseAuthError?.message ?? null,
    });

    if (insertError.code === "23505") {
      return NextResponse.json(
        { error: "That workspace URL is already in use." },
        { status: 409 }
      );
    }

    return NextResponse.json(
      {
        error: "Unable to create your business workspace.",
        ...(process.env.NODE_ENV === "development"
          ? {
              diagnostic: {
                code: insertError.code,
                message: insertError.message,
                details: insertError.details,
                hint: insertError.hint,
                authentication: authDiagnostics,
                databaseAuthentication: databaseAuthContext,
                databaseAuthError:
                  databaseAuthError?.message ?? null,
              },
            }
          : {}),
      },
      { status: 500 }
    );
  }

  // 7. Fetch the business in a separate database request.
  const { data: business, error: fetchError } = await supabase
    .from("businesses")
    .select("id, name, slug, industry")
    .eq("slug", slug)
    .single();

  if (fetchError || !business) {
    console.error("Business created but workspace lookup failed:", {
      message: fetchError?.message,
      code: fetchError?.code,
      details: fetchError?.details,
      hint: fetchError?.hint,
    });

    return NextResponse.json(
      {
        error:
          "Workspace created, but its details could not be loaded.",
      },
      { status: 500 }
    );
  }

  // 8. Return the successfully created workspace.
  return NextResponse.json({ business }, { status: 201 });
}
