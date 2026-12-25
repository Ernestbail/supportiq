import "server-only";

export type SquareEnvironment = "sandbox" | "production";

export class SquareOAuthConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SquareOAuthConfigurationError";
  }
}

export interface SquareOAuthConfig {
  applicationId: string;
  applicationSecret: string;
  redirectUri: string;
  environment: SquareEnvironment;
}

const SQUARE_SCOPES = [
  "MERCHANT_PROFILE_READ",
  "PAYMENTS_READ",
  "ORDERS_READ",
  "CUSTOMERS_READ",
] as const;

export function getSquareOAuthConfig(): SquareOAuthConfig {
  const applicationId = process.env.SQUARE_APPLICATION_ID?.trim();
  const applicationSecret = process.env.SQUARE_APPLICATION_SECRET?.trim();
  const redirectUri = process.env.SQUARE_REDIRECT_URI?.trim();
  const environment = process.env.SQUARE_ENVIRONMENT?.trim();

  if (!applicationId || !applicationSecret || !redirectUri || !environment) {
    throw new SquareOAuthConfigurationError(
      "Square OAuth configuration is incomplete."
    );
  }

  if (environment !== "sandbox" && environment !== "production") {
    throw new SquareOAuthConfigurationError(
      "Square environment must be sandbox or production."
    );
  }

  let parsedRedirectUri: URL;

  try {
    parsedRedirectUri = new URL(redirectUri);
  } catch {
    throw new SquareOAuthConfigurationError(
      "Square redirect URI must be a valid URL."
    );
  }

  const isLocalhost =
    parsedRedirectUri.hostname === "localhost" ||
    parsedRedirectUri.hostname === "127.0.0.1";

  if (
    environment === "production" &&
    parsedRedirectUri.protocol !== "https:"
  ) {
    throw new SquareOAuthConfigurationError(
      "Production Square redirect URI must use HTTPS."
    );
  }

  if (
    environment === "sandbox" &&
    parsedRedirectUri.protocol !== "https:" &&
    !(parsedRedirectUri.protocol === "http:" && isLocalhost)
  ) {
    throw new SquareOAuthConfigurationError(
      "Sandbox redirect URI must use HTTPS or localhost HTTP."
    );
  }

  if (parsedRedirectUri.username || parsedRedirectUri.password) {
    throw new SquareOAuthConfigurationError(
      "Square redirect URI cannot contain credentials."
    );
  }
  if (
    parsedRedirectUri.pathname !==
      "/api/payment-connections/square/callback" ||
    parsedRedirectUri.search ||
    parsedRedirectUri.hash
  ) {
    throw new SquareOAuthConfigurationError(
      "Square redirect URI must use the exact callback path without query parameters or fragments."
    );
  }

  return {
    applicationId,
    applicationSecret,
    redirectUri: parsedRedirectUri.toString(),
    environment,
  };
}

export function buildSquareAuthorizationUrl(
  state: string,
  config: SquareOAuthConfig = getSquareOAuthConfig()
): string {
  if (!/^[0-9a-f]{64}$/.test(state)) {
    throw new Error("A valid OAuth state token is required.");
  }

  const baseUrl =
    config.environment === "sandbox"
      ? "https://" + "connect.squareupsandbox.com/oauth2/authorize"
      : "https://" + "connect.squareup.com/oauth2/authorize";

  const authorizationUrl = new URL(baseUrl);

  authorizationUrl.searchParams.set("client_id", config.applicationId);
  authorizationUrl.searchParams.set("scope", SQUARE_SCOPES.join(" "));
  authorizationUrl.searchParams.set("state", state);

  if (config.environment === "production") {
    authorizationUrl.searchParams.set("session", "false");
  }

  return authorizationUrl.toString();
}
