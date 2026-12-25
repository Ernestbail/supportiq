
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  PaymentProviderAdapter,
  PaymentProviderCapabilities,
} from "./types";

function createAdapter(provider: string): PaymentProviderAdapter {
  const capabilities: PaymentProviderCapabilities = {
    canRetrievePayments: true,
    canRetrieveRefunds: true,
    canCreateRefunds: true,
    supportsIdempotency: true,
  };

  return {
    provider,
    getCapabilities: () => capabilities,
    getPayment: async () => {
      throw new Error("Not implemented in registry test.");
    },
    getRefund: async () => {
      throw new Error("Not implemented in registry test.");
    },
    createRefund: async () => {
      throw new Error("Not implemented in registry test.");
    },
  };
}

describe("payment provider registry", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("registers and retrieves a provider", async () => {
    const registry = await import("./registry");
    const adapter = createAdapter("square");

    registry.registerPaymentProvider(adapter);

    expect(registry.getPaymentProvider("square")).toBe(adapter);
    expect(registry.hasPaymentProvider("square")).toBe(true);
  });

  it("normalizes provider keys to lowercase", async () => {
    const registry = await import("./registry");
    const adapter = createAdapter("Square");

    registry.registerPaymentProvider(adapter);

    expect(registry.getPaymentProvider("SQUARE")).toBe(adapter);
    expect(registry.hasPaymentProvider("square")).toBe(true);
  });

  it("rejects duplicate provider registrations", async () => {
    const registry = await import("./registry");

    registry.registerPaymentProvider(createAdapter("square"));

    expect(() =>
      registry.registerPaymentProvider(createAdapter("SQUARE"))
    ).toThrow('Payment provider "square" is already registered.');
  });

  it("rejects an empty provider key", async () => {
    const registry = await import("./registry");

    expect(() =>
      registry.registerPaymentProvider(createAdapter("   "))
    ).toThrow("Payment provider key cannot be empty.");
  });

  it("throws when retrieving an unknown provider", async () => {
    const registry = await import("./registry");

    expect(() => registry.getPaymentProvider("unknown")).toThrow(
      'Payment provider "unknown" is not registered.'
    );
  });

  it("lists registered providers in sorted order", async () => {
    const registry = await import("./registry");

    registry.registerPaymentProvider(createAdapter("stripe"));
    registry.registerPaymentProvider(createAdapter("square"));
    registry.registerPaymentProvider(createAdapter("paypal"));

    expect(registry.listPaymentProviders()).toEqual([
      "paypal",
      "square",
      "stripe",
    ]);
  });
});
