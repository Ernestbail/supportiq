
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { createClient } from "@/lib/supabase/server";
import OnboardingForm from "./onboarding-form";

/**
 * Ensures onboarding is available only to authenticated users
 * who do not already belong to a business workspace.
 */
async function OnboardingContent() {
  // Wait for a real request before reading the authenticated session.
  await connection();

  const supabase = await createClient();

  // Verify the user's Supabase session.
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    redirect("/login");
  }

  // Check whether the user already belongs to a workspace.
  const {
    data: membership,
    error: membershipError,
  } = await supabase
    .from("business_members")
    .select("business_id")
    .eq("user_id", user.id)
    .limit(1)
    .maybeSingle();

  if (membershipError) {
    console.error(
      "Onboarding membership verification failed:",
      membershipError.code
    );

    return (
      <main className="flex min-h-screen items-center justify-center bg-gray-50 p-6">
        <p className="text-sm text-red-700">
          We could not verify your workspace. Please try again.
        </p>
      </main>
    );
  }

  // Existing members should go directly to the dashboard.
  if (membership) {
    redirect("/");
  }

  // New users can create their business workspace.
  return <OnboardingForm />;
}

/**
 * Displays a loading screen while onboarding is prepared.
 */
export default function OnboardingPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-gray-50">
          <p className="text-sm text-gray-500">
            Preparing your workspace...
          </p>
        </main>
      }
    >
      <OnboardingContent />
    </Suspense>
  );
}
