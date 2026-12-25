import "server-only";

import { createClient } from "@/lib/supabase/server";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const PAYMENT_ADMIN_ROLES = ["owner", "admin"] as const;

export class BusinessAuthorizationError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 401 | 403 | 500
  ) {
    super(message);
    this.name = "BusinessAuthorizationError";
  }
}

export interface AuthorizedBusinessAccess {
  businessId: string;
  userId: string;
  role: string;
  supabase: Awaited<ReturnType<typeof createClient>>;
}

export async function authorizeBusinessAccess(
  businessId: string,
  allowedRoles: readonly string[] = PAYMENT_ADMIN_ROLES
): Promise<AuthorizedBusinessAccess> {
  if (
    typeof businessId !== "string" ||
    !UUID_PATTERN.test(businessId)
  ) {
    throw new BusinessAuthorizationError(
      "A valid business ID is required.",
      400
    );
  }

  if (
    !Array.isArray(allowedRoles) ||
    allowedRoles.length === 0 ||
    allowedRoles.some(
      (role) => typeof role !== "string" || !role.trim()
    )
  ) {
    throw new BusinessAuthorizationError(
      "Valid business permissions are required.",
      500
    );
  }

  const supabase = await createClient();

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    throw new BusinessAuthorizationError(
      "Authentication is required.",
      401
    );
  }

  const { data: membership, error: membershipError } = await supabase
    .from("business_members")
    .select("role")
    .eq("business_id", businessId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (membershipError) {
    throw new BusinessAuthorizationError(
      "Unable to verify business permissions.",
      500
    );
  }

  if (
    !membership ||
    typeof membership.role !== "string" ||
    !allowedRoles.includes(membership.role)
  ) {
    throw new BusinessAuthorizationError(
      "Business access is not authorized.",
      403
    );
  }

  return {
    businessId,
    userId: user.id,
    role: membership.role,
    supabase,
  };
}
