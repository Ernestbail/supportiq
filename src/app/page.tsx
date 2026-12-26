import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";

import DashboardClient from "./dashboard-client";
import { createClient } from "@/lib/supabase/server";

// This component loads the authenticated user's business workspace.
async function DashboardContent() {
  // Ensure this page uses request-time data.
  await connection();

  const supabase = await createClient();

  // Step 1: Check whether the user is authenticated.
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    redirect("/login");
  }

  // Step 2: Find the user's business membership.
  const { data: membership, error: membershipError } = await supabase
    .from("business_members")
    .select("business_id, role")
    .eq("user_id", user.id)
    .maybeSingle();

  if (membershipError) {
    console.error("Business membership lookup failed:", membershipError);
    redirect("/onboarding");
  }

  if (!membership) {
    redirect("/onboarding");
  }

  // Step 3: Load the business details for the dashboard.
  const { data: business, error: businessError } = await supabase
    .from("businesses")
    .select("name, industry")
    .eq("id", membership.business_id)
    .single();

  if (businessError || !business) {
    console.error("Business lookup failed:", businessError);
    redirect("/onboarding");
  }

  // Step 4: Pass the workspace information to the dashboard.
  return (
    <DashboardClient
      businessId={membership.business_id}
      businessName={business.name}
      industry={business.industry}
      role={membership.role}
    />
  );
}

// Loading state while the dashboard data is retrieved.
export default function DashboardPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-slate-950">
          <p className="text-slate-300">
            Loading BailTech Connect...
          </p>
        </main>
      }
    >
      <DashboardContent />
    </Suspense>
  );
}