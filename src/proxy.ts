import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

/**
 * Next.js 16 entry point for Supabase session management.
 */
export async function proxy(request: NextRequest) {
  return updateSession(request);
}

/**
 * Skip static assets and image files to avoid unnecessary
 * authentication work.
 */
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map)$).*)",
  ],
};
