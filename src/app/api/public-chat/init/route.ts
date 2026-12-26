
import { createAdminClient } from "@/lib/supabase/admin";
import {
  createPublicSessionToken,
  hashPublicSessionToken,
  isAllowedPublicChatOrigin,
} from "@/lib/public-chat/security";
import { getPublicChatVisitorIdentifier } from "@/lib/public-chat/visitor";
import { checkPublicChatRateLimit } from "@/lib/public-chat/rate-limit";


const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

function corsHeaders(origin: string) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

function validSlug(value: string | null): value is string {
  return !!value &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) &&
    value.length >= 3 &&
    value.length <= 60;
}

export async function OPTIONS(request: Request) {
  const origin = request.headers.get("origin");
  const slug = new URL(request.url).searchParams.get("slug");

  if (!origin || !validSlug(slug)) {
    return new Response(null, { status: 400 });
  }

  const admin = createAdminClient();

  const { data: business } = await admin
    .from("businesses")
    .select("id")
    .eq("slug", slug)
    .maybeSingle();

  if (!business) {
    return new Response(null, { status: 403 });
  }

  const { data: settings } = await admin
    .from("business_settings")
    .select("public_chat_enabled, allowed_origins")
    .eq("business_id", business.id)
    .maybeSingle();

  if (
    !settings?.public_chat_enabled ||
    !isAllowedPublicChatOrigin(origin, settings.allowed_origins ?? [])
  ) {
    return new Response(null, { status: 403 });
  }

  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(origin),
      "Access-Control-Max-Age": "600",
    },
  });
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const slug = new URL(request.url).searchParams.get("slug");

  if (!origin || !validSlug(slug)) {
    return Response.json(
      { error: "Invalid public chat request." },
      { status: 400 }
    );
  }

  let visitorIdentifier: string;

  try {
    visitorIdentifier = getPublicChatVisitorIdentifier(request);
  } catch {
    return Response.json(
      { error: "Unable to verify this request." },
      { status: 403 }
    );
  }

  const admin = createAdminClient();

  const { data: business, error: businessError } = await admin
    .from("businesses")
    .select("id, name")
    .eq("slug", slug)
    .maybeSingle();

  if (businessError || !business) {
    return Response.json(
      { error: "Public chat is unavailable." },
      { status: 404 }
    );
  }

  const { data: settings, error: settingsError } = await admin
    .from("business_settings")
    .select("public_chat_enabled, allowed_origins, greeting")
    .eq("business_id", business.id)
    .maybeSingle();

  if (settingsError || !settings?.public_chat_enabled) {
    return Response.json(
      { error: "Public chat is unavailable." },
      { status: 404 }
    );
  }

  if (
    !isAllowedPublicChatOrigin(origin, settings.allowed_origins ?? [])
  ) {
    return Response.json(
      { error: "This website is not authorized to use this chat." },
      { status: 403 }
    );
  }

  const headers = corsHeaders(origin);

  try {
    const allowed = await checkPublicChatRateLimit(
      business.id,
      visitorIdentifier,
      "initialize"
    );

    if (!allowed) {
      return Response.json(
        { error: "Too many chat requests. Please try again later." },
        { status: 429, headers }
      );
    }
  } catch {
    return Response.json(
      { error: "Chat is temporarily unavailable." },
      { status: 503, headers }
    );
  }

  const { data: conversation, error: conversationError } = await admin
    .from("conversations")
    .insert({
      business_id: business.id,
      channel: "website",
    })
    .select("id")
    .single();

  if (conversationError || !conversation) {
    console.error(
      "Public conversation creation failed:",
      conversationError?.code
    );

    return Response.json(
      { error: "Unable to start a conversation." },
      { status: 500, headers }
    );
  }

  const rawToken = createPublicSessionToken();
  const tokenHash = hashPublicSessionToken(rawToken);
  const expiresAt = new Date(
    Date.now() + SESSION_LIFETIME_MS
  ).toISOString();

  const { error: sessionError } = await admin
    .from("conversation_public_sessions")
    .insert({
      business_id: business.id,
      conversation_id: conversation.id,
      token_hash: tokenHash,
      expires_at: expiresAt,
    });

  if (sessionError) {
    console.error("Public session creation failed:", sessionError.code);

    await admin
      .from("conversations")
      .delete()
      .eq("id", conversation.id)
      .eq("business_id", business.id);

    return Response.json(
      { error: "Unable to start a secure chat session." },
      { status: 500, headers }
    );
  }

  return Response.json(
    {
      business: {
        name: business.name,
      },
      conversationId: conversation.id,
      sessionToken: rawToken,
      expiresAt,
      greeting: settings.greeting ?? null,
    },
    {
      status: 201,
      headers: {
        ...headers,
        "Cache-Control": "no-store",
      },
    }
  );
}
