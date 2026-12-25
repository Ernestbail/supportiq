const SQUARE_OAUTH_HOSTS = new Set([
  "connect.squareupsandbox.com",
  "connect.squareup.com",
]);

const STATE_PATTERN = /^[0-9a-f]{64}$/;

export async function startSquareOAuth(
  businessId: string
): Promise<string> {
  const response = await fetch("/api/payment-connections", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ businessId }),
    cache: "no-store",
  });

  const data: unknown = await response.json();

  if (!response.ok) {
    const message =
      typeof data === "object" &&
      data !== null &&
      "error" in data &&
      typeof data.error === "string"
        ? data.error
        : "Unable to start Square authorization.";

    throw new Error(message);
  }

  if (
    typeof data !== "object" ||
    data === null ||
    !("authorizationUrl" in data) ||
    typeof data.authorizationUrl !== "string"
  ) {
    throw new Error("Invalid Square authorization response.");
  }

  let authorizationUrl: URL;

  try {
    authorizationUrl = new URL(data.authorizationUrl);
  } catch {
    throw new Error("Invalid Square authorization URL.");
  }

  if (
    authorizationUrl.protocol !== "https:" ||
    !SQUARE_OAUTH_HOSTS.has(authorizationUrl.hostname) ||
    authorizationUrl.username ||
    authorizationUrl.password ||
    authorizationUrl.pathname !== "/oauth2/authorize" ||
    authorizationUrl.hash ||
    !authorizationUrl.searchParams.get("client_id") ||
    !STATE_PATTERN.test(
      authorizationUrl.searchParams.get("state") ?? ""
    )
  ) {
    throw new Error("Square authorization URL failed security validation.");
  }

  return authorizationUrl.toString();
}
