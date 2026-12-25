
import { createClient } from "@/lib/supabase/server";

const ADMIN_ROLES = ["owner", "admin"];

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const supabase = await createClient();

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return Response.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  const url = new URL(request.url);
  const businessId = url.searchParams.get("businessId");

  if (!businessId || !UUID_PATTERN.test(businessId)) {
    return Response.json(
      { error: "A valid business ID is required." },
      { status: 400 }
    );
  }

  const { data: membership, error: membershipError } = await supabase
    .from("business_members")
    .select("role")
    .eq("business_id", businessId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (membershipError) {
    console.error(
      "Payment connection membership check failed:",
      membershipError.code
    );

    return Response.json(
      { error: "Unable to verify workspace access." },
      { status: 500 }
    );
  }

  if (!membership || !ADMIN_ROLES.includes(membership.role)) {
    return Response.json(
      { error: "Only business owners and admins can view payment connections." },
      { status: 403 }
    );
  }

  const { data: connections, error: connectionsError } = await supabase
    .from("business_payment_connections")
    .select(
      "id, business_id, provider, status, external_account_id, connected_at, disconnected_at"
    )
    .eq("business_id", businessId)
    .order("created_at", { ascending: false });

  if (connectionsError) {
    console.error(
      "Payment connection lookup failed:",
      connectionsError.code
    );

    return Response.json(
      { error: "Unable to load payment connections." },
      { status: 500 }
    );
  }

  return Response.json({
    connections: connections ?? [],
  });
}

export async function POST(request: Request) {
  // Require a same-origin browser request.
  const requestOrigin = new URL(request.url).origin;
  const origin = request.headers.get("origin");

  if (!origin || origin !== requestOrigin) {
    return Response.json(
      { error: "Invalid request origin." },
      {
        status: 403,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "A valid JSON request body is required." },
      {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }

  if (
    typeof body !== "object" ||
    body === null ||
    !("businessId" in body) ||
    typeof body.businessId !== "string" ||
    !UUID_PATTERN.test(body.businessId)
  ) {
    return Response.json(
      { error: "A valid business ID is required." },
      {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }

  try {
    const { initiateSquareOAuth } = await import(
      "@/lib/payments/square/initiate"
    );

    const result = await initiateSquareOAuth(body.businessId);

    return Response.json(
      {
        connectionId: result.connectionId,
        authorizationUrl: result.authorizationUrl,
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "Pragma": "no-cache",
        },
      }
    );
  } catch (error) {
    const { SquareOAuthInitiationError } = await import(
      "@/lib/payments/square/initiate"
    );

    if (error instanceof SquareOAuthInitiationError) {
      return Response.json(
        { error: error.message },
        {
          status: error.status,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    console.error("Square OAuth initiation failed.");

    return Response.json(
      { error: "Unable to start Square authorization." },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }
}
