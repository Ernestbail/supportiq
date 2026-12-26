"use client";

import { useEffect, useState } from "react";
import { formatAccountLabel } from "@/lib/payments/format-account-label";
import { startSquareOAuth } from "@/lib/payments/square/start-connection";

import {
  paymentConnectionsResponseSchema,
  type PaymentConnectionRow,
} from "@/lib/payments/connection-schema";



type Props = {
  businessId: string;
};

type SquareLocation = {
  id: string;
  name: string;
  status: string;
  address?: {
    addressLine1?: string;
    locality?: string;
    administrativeDistrictLevel1?: string;
    postalCode?: string;
    country?: string;
  };
};

type SquareLocationState = {
  loading: boolean;
  error: string | null;
  locations: SquareLocation[] | null;
};

const PROVIDERS = [
  { key: "square", name: "Square", description: "Accept and manage payments through Square." },
  { key: "stripe", name: "Stripe", description: "Accept and manage payments through Stripe." },
];

function statusStyle(status: PaymentConnectionRow["status"]) {
  switch (status) {
    case "connected":
      return "bg-green-500/10 text-green-400";
    case "pending":
      return "bg-yellow-500/10 text-yellow-400";
    case "error":
      return "bg-red-500/10 text-red-400";
    default:
      return "bg-slate-700 text-slate-300";
  }
}

export default function PaymentIntegrationsClient({ businessId }: Props) {
  const [connections, setConnections] = useState<PaymentConnectionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [startingSquare, setStartingSquare] = useState(false);
  const [squareLocationStates, setSquareLocationStates] = useState<
    Record<string, SquareLocationState>
  >({});


  async function handleLoadSquareLocations(connection: PaymentConnectionRow) {
    const connectionId = connection.id;

    if (connection.provider !== "square" || connection.status !== "connected") {
      return;
    }

    if (squareLocationStates[connectionId]?.loading) {
      return;
    }

    setSquareLocationStates((previous) => ({
      ...previous,
      [connectionId]: {
        loading: true,
        error: null,
        locations: previous[connectionId]?.locations ?? null,
      },
    }));

    try {
      const params = new URLSearchParams({
        businessId,
        connectionId,
      });

      const response = await fetch(
        `/api/payment-connections/square/locations?${params.toString()}`,
        { cache: "no-store" }
      );

      const data: unknown = await response.json();

      if (!response.ok) {
        const message =
          typeof data === "object" &&
          data !== null &&
          "error" in data &&
          typeof data.error === "string"
            ? data.error
            : "Unable to load Square locations.";

        throw new Error(message);
      }

      if (
        typeof data !== "object" ||
        data === null ||
        !("locations" in data) ||
        !Array.isArray(data.locations)
      ) {
        throw new Error("The Square locations response was invalid.");
      }

      const locations: SquareLocation[] = data.locations.map((location) => {
        if (
          typeof location !== "object" ||
          location === null ||
          !("id" in location) ||
          typeof location.id !== "string" ||
          !("name" in location) ||
          typeof location.name !== "string" ||
          !("status" in location) ||
          typeof location.status !== "string"
        ) {
          throw new Error("The Square locations response contained invalid data.");
        }

        const address =
          "address" in location &&
          typeof location.address === "object" &&
          location.address !== null
            ? location.address
            : undefined;

        return {
          id: location.id,
          name: location.name,
          status: location.status,
          ...(address
            ? {
                address: {
                  addressLine1:
                    "addressLine1" in address &&
                    typeof address.addressLine1 === "string"
                      ? address.addressLine1
                      : undefined,
                  locality:
                    "locality" in address &&
                    typeof address.locality === "string"
                      ? address.locality
                      : undefined,
                  administrativeDistrictLevel1:
                    "administrativeDistrictLevel1" in address &&
                    typeof address.administrativeDistrictLevel1 === "string"
                      ? address.administrativeDistrictLevel1
                      : undefined,
                  postalCode:
                    "postalCode" in address &&
                    typeof address.postalCode === "string"
                      ? address.postalCode
                      : undefined,
                  country:
                    "country" in address &&
                    typeof address.country === "string"
                      ? address.country
                      : undefined,
                },
              }
            : {}),
        };
      });

      setSquareLocationStates((previous) => ({
        ...previous,
        [connectionId]: {
          loading: false,
          error: null,
          locations,
        },
      }));
    } catch (err) {
      setSquareLocationStates((previous) => ({
        ...previous,
        [connectionId]: {
          loading: false,
          error:
            err instanceof Error
              ? err.message
              : "Unable to load Square locations.",
          locations: null,
        },
      }));
    }
  }

  async function handleConnectSquare() {
    if (startingSquare) return;

    setStartingSquare(true);
    setActionError(null);

    try {
      const authorizationUrl = await startSquareOAuth(businessId);
      window.location.assign(authorizationUrl);
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Unable to start Square authorization."
      );
      setStartingSquare(false);
    }
  }

  useEffect(() => {
    let cancelled = false;

    async function loadConnections() {
      setLoading(true);
      setError(null);

      try {
        const response = await fetch(
          `/api/payment-connections?businessId=${encodeURIComponent(businessId)}`,
          { cache: "no-store" }
        );

        const data: unknown = await response.json();

        if (!response.ok) {
          const message =
            typeof data === "object" &&
            data !== null &&
            "error" in data &&
            typeof data.error === "string"
              ? data.error
              : "Unable to load payment connections.";

          throw new Error(message);
        }

        const parsed = paymentConnectionsResponseSchema.safeParse(data);

        if (!parsed.success) {
          throw new Error("The payment connections response was invalid.");
        }

        if (
          parsed.data.connections.some(
            (connection) => connection.business_id !== businessId
          )
        ) {
          throw new Error(
            "The payment connections response contained an invalid business reference."
          );
        }

        if (!cancelled) {
          setConnections(parsed.data.connections);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Unable to load payment connections."
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void loadConnections();

    return () => {
      cancelled = true;
    };
  }, [businessId]);

  return (
    <div className="flex-1 space-y-6 p-6">
      <div>
        <h2 className="text-2xl font-semibold">Payment Integrations</h2>
        <p className="mt-2 text-sm text-slate-400">
          Manage the payment providers connected to this business.
        </p>
      </div>

      {loading && (
        <p className="text-sm text-slate-400">
          Loading payment connections...
        </p>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-800 bg-red-950/30 p-4 text-sm text-red-300"
        >
          {error}
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="rounded-xl border border-red-800 bg-red-950/30 p-4 text-sm text-red-300"
        >
          {actionError}
        </div>
      )}

      {!loading && !error && (
        <div className="grid gap-5 lg:grid-cols-2">
          {PROVIDERS.map((provider) => {
            const providerConnections = connections.filter(
              (connection) => connection.provider === provider.key
            );

            return (
              <section
                key={provider.key}
                className="rounded-2xl border border-slate-800 bg-slate-900 p-6"

              >
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-lg font-semibold">{provider.name}</h3>
                    <p className="mt-2 text-sm text-slate-400">
                      {provider.description}
                    </p>
                  </div>

                  <span className="rounded-full bg-slate-800 px-3 py-1 text-xs text-slate-300">
                    {providerConnections.length} account
                    {providerConnections.length === 1 ? "" : "s"}
                  </span>

                  {provider.key === "square" && (
                    <button
                      type="button"
                      onClick={handleConnectSquare}
                      disabled={startingSquare}
                      className="rounded-lg bg-white px-4 py-2 text-sm font-medium text-slate-900 transition hover:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {startingSquare ? "Connecting..." : "Connect Square"}
                    </button>
                  )}
                </div>

                <div className="mt-6 space-y-3">
                  {providerConnections.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-slate-700 p-4 text-sm text-slate-400">
                      No {provider.name} accounts connected.
                    </p>
                  ) : (
                    providerConnections.map((connection) => (
                      <div
                        key={connection.id}
                        className="rounded-lg border border-slate-800 bg-slate-950 p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <span className="text-sm font-medium">
                            {formatAccountLabel(connection.external_account_id)}
                          </span>

                          <span
                            className={`rounded-full px-3 py-1 text-xs capitalize ${statusStyle(connection.status)}`}
                          >
                            {connection.status.replace("_", " ")}
                          </span>
                        </div>

                        {connection.connected_at && (
                          <p className="mt-2 text-xs text-slate-500">
                            Connected{" "}
                            {new Date(connection.connected_at).toLocaleDateString()}
                          </p>
                        )}

                        {connection.provider === "square" &&
                          connection.status === "connected" && (
                            <div className="mt-4">
                              <button
                                type="button"
                                onClick={() => handleLoadSquareLocations(connection)}
                                disabled={squareLocationStates[connection.id]?.loading}
                                className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {squareLocationStates[connection.id]?.loading
                                  ? "Loading locations..."
                                  : "Load locations"}
                              </button>

                              {squareLocationStates[connection.id]?.error && (
                                <p role="alert" className="mt-3 text-sm text-red-400">
                                  {squareLocationStates[connection.id].error}
                                </p>
                              )}

                              {squareLocationStates[connection.id]?.locations !== null &&
                                squareLocationStates[connection.id]?.locations !== undefined && (
                                  <div className="mt-4 space-y-3">
                                    {squareLocationStates[connection.id].locations?.length === 0 ? (
                                      <p className="text-sm text-slate-400">
                                        No locations were returned by Square for this account.
                                      </p>
                                    ) : (
                                      squareLocationStates[connection.id].locations?.map((location) => {
                                        const address = location.address
                                          ? [
                                              location.address.addressLine1,
                                              location.address.locality,
                                              location.address.administrativeDistrictLevel1,
                                              location.address.postalCode,
                                              location.address.country,
                                            ].filter(Boolean).join(", ")
                                          : "";

                                        return (
                                          <div
                                            key={location.id}
                                            className="rounded-lg border border-slate-800 bg-slate-900/70 p-3"
                                          >
                                            <p className="text-sm font-medium text-slate-200">
                                              {location.name}
                                            </p>
                                            <p className="mt-1 text-xs capitalize text-slate-400">
                                              Status: {location.status.toLowerCase()}
                                            </p>
                                            {address && (
                                              <p className="mt-1 text-xs text-slate-500">
                                                {address}
                                              </p>
                                            )}
                                          </div>
                                        );
                                      })
                                    )}
                                  </div>
                                )}
                            </div>
                          )}
                      </div>
                    ))
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
        <h3 className="font-medium">Secure payment connections</h3>
        <p className="mt-2 text-sm text-slate-400">
          Payment credentials are stored securely on the server and are never
          displayed in this dashboard. Provider authorization and account
          Square authorization is managed by Square and scoped to this business.
        </p>
      </div>
    </div>
  );
}
