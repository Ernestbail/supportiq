
import "server-only";

import type { PaymentProviderAdapter } from "./types";

const adapters = new Map<string, PaymentProviderAdapter>();

/**
 * Register a payment provider adapter.
 * Provider keys are normalized to lowercase.
 */
export function registerPaymentProvider(
  adapter: PaymentProviderAdapter
): void {
  const provider = adapter.provider.trim().toLowerCase();

  if (!provider) {
    throw new Error("Payment provider key cannot be empty.");
  }

  if (adapters.has(provider)) {
    throw new Error(
      `Payment provider "${provider}" is already registered.`
    );
  }

  adapters.set(provider, adapter);
}

/**
 * Retrieve a registered payment provider adapter.
 */
export function getPaymentProvider(
  provider: string
): PaymentProviderAdapter {
  const normalizedProvider = provider.trim().toLowerCase();
  const adapter = adapters.get(normalizedProvider);

  if (!adapter) {
    throw new Error(
      `Payment provider "${normalizedProvider}" is not registered.`
    );
  }

  return adapter;
}

/**
 * Check whether a provider adapter is registered.
 */
export function hasPaymentProvider(provider: string): boolean {
  return adapters.has(provider.trim().toLowerCase());
}

/**
 * List registered provider keys.
 */
export function listPaymentProviders(): string[] {
  return [...adapters.keys()].sort();
}
