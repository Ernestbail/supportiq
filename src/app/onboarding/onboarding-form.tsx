
"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

const INDUSTRIES = [
  { value: "beauty", label: "Beauty and salons" },
  { value: "insurance", label: "Insurance" },
  { value: "real_estate", label: "Real estate" },
  { value: "dental", label: "Dental practices" },
  { value: "ecommerce", label: "E-commerce" },
  { value: "property_management", label: "Property management" },
  { value: "other", label: "Other" },
] as const;

type ApiErrorResponse = {
  error?: string;
  diagnostic?: {
    code?: string;
    message?: string;
    details?: string;
    hint?: string;
    authentication?: {
      userId?: string;
      jwtSubject?: string | null;
      jwtRole?: string | null;
      claimsError?: string | null;
      identityMatches?: boolean;
    };
    databaseAuthentication?: {
      uid?: string | null;
      role?: string | null;
      current_user?: string | null;
    } | null;
    databaseAuthError?: string | null;
  };
};

/**
 * Converts a business name into a URL-friendly workspace slug.
 */
function createSlug(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

export default function OnboardingForm() {
  const router = useRouter();

  const [businessName, setBusinessName] = useState("");
  const [slug, setSlug] = useState("");
  const [industry, setIndustry] = useState("other");
  const [slugEdited, setSlugEdited] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  function handleBusinessNameChange(value: string) {
    setBusinessName(value);

    if (!slugEdited) {
      setSlug(createSlug(value));
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    setError("");
    setLoading(true);

    try {
      const response = await fetch("/api/businesses", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: businessName.trim(),
          slug: slug.trim(),
          industry,
        }),
      });

      const result = (await response.json()) as ApiErrorResponse;

      if (!response.ok) {
        const diagnostic = result.diagnostic;
        const authentication = diagnostic?.authentication;
        const databaseAuthentication =
          diagnostic?.databaseAuthentication;

        // Display database and authentication diagnostics during development.
        const diagnosticLines = diagnostic
          ? [
              diagnostic.code &&
                `Database code: ${diagnostic.code}`,

              diagnostic.message &&
                `Database message: ${diagnostic.message}`,

              diagnostic.details &&
                `Database details: ${diagnostic.details}`,

              diagnostic.hint &&
                `Database hint: ${diagnostic.hint}`,

              authentication &&
                `Authenticated user ID: ${
                  authentication.userId ?? "Not available"
                }`,

              authentication &&
                `JWT subject: ${
                  authentication.jwtSubject ?? "Not available"
                }`,

              authentication &&
                `JWT role: ${
                  authentication.jwtRole ?? "Not available"
                }`,

              authentication &&
                `JWT subject matches user: ${
                  authentication.identityMatches === undefined
                    ? "Not available"
                    : String(authentication.identityMatches)
                }`,

              authentication?.claimsError &&
                `JWT claims error: ${authentication.claimsError}`,

              databaseAuthentication &&
                `Database auth.uid(): ${
                  databaseAuthentication.uid ?? "NULL / Not available"
                }`,

              databaseAuthentication &&
                `Database auth.role(): ${
                  databaseAuthentication.role ?? "NULL / Not available"
                }`,

              databaseAuthentication &&
                `Database current_user: ${
                  databaseAuthentication.current_user ?? "Not available"
                }`,

              diagnostic.databaseAuthError &&
                `Database authentication error: ${diagnostic.databaseAuthError}`,
            ].filter(Boolean)
          : [];

        setError(
          `${result.error || "Unable to create your workspace."}${
            diagnosticLines.length
              ? `\n\n${diagnosticLines.join("\n")}`
              : ""
          }`
        );

        return;
      }

      // Workspace created successfully. Open the dashboard.
      router.replace("/");
      router.refresh();
    } catch {
      setError("A connection error occurred. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 px-5 py-12">
      <section className="w-full max-w-xl rounded-2xl border border-gray-200 bg-white p-8 shadow-sm">
        <p className="text-sm font-semibold text-blue-600">
          BAILTECH CONNECT
        </p>

        <h1 className="mt-3 text-3xl font-bold text-gray-900">
          Set up your business
        </h1>

        <p className="mt-2 text-sm text-gray-600">
          Create your workspace. You can configure your AI assistant,
          knowledge base, and team after setup.
        </p>

        <form onSubmit={handleSubmit} className="mt-8 space-y-5">
          <div>
            <label
              htmlFor="businessName"
              className="mb-2 block text-sm font-medium text-gray-700"
            >
              Business name
            </label>

            <input
              id="businessName"
              type="text"
              required
              minLength={2}
              maxLength={120}
              value={businessName}
              onChange={(event) =>
                handleBusinessNameChange(event.target.value)
              }
              placeholder="Example: Bright Smile Dental"
              className="w-full rounded-lg border border-gray-300 px-4 py-3 text-gray-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
            />
          </div>

          <div>
            <label
              htmlFor="slug"
              className="mb-2 block text-sm font-medium text-gray-700"
            >
              Workspace URL
            </label>

            <div className="flex items-center rounded-lg border border-gray-300 focus-within:border-blue-500">
              <span className="whitespace-nowrap pl-3 text-sm text-gray-400">
                /workspace/
              </span>

              <input
                id="slug"
                type="text"
                required
                minLength={3}
                maxLength={60}
                pattern="[a-z0-9]+(-[a-z0-9]+)*"
                value={slug}
                onChange={(event) => {
                  setSlugEdited(true);
                  setSlug(createSlug(event.target.value));
                }}
                placeholder="bright-smile-dental"
                className="min-w-0 flex-1 rounded-r-lg px-3 py-3 text-gray-900 outline-none"
              />
            </div>

            <p className="mt-1 text-xs text-gray-500">
              Lowercase letters, numbers, and hyphens only.
            </p>
          </div>

          <div>
            <label
              htmlFor="industry"
              className="mb-2 block text-sm font-medium text-gray-700"
            >
              Business industry
            </label>

            <select
              id="industry"
              required
              value={industry}
              onChange={(event) => setIndustry(event.target.value)}
              className="w-full rounded-lg border border-gray-300 bg-white px-4 py-3 text-gray-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
            >
              {INDUSTRIES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>

          {error && (
            <p
              role="alert"
              className="whitespace-pre-wrap break-words rounded-lg bg-red-50 p-3 text-sm text-red-700"
            >
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg bg-blue-600 px-4 py-3 font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? "Creating workspace..." : "Create business workspace"}
          </button>
        </form>
      </section>
    </main>
  );
}
