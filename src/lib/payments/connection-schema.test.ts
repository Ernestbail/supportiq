import { describe, expect, it } from "vitest";
import {
  paymentConnectionSchema,
  paymentConnectionsResponseSchema,
} from "./connection-schema";

const validConnection = {
  id: "550e8400-e29b-41d4-a716-446655440000",
  business_id: "550e8400-e29b-41d4-a716-446655440001",
  provider: "square",
  status: "connected",
  external_account_id: "square-account-123",
  connected_at: "2026-12-24T13:00:00.000Z",
  disconnected_at: null,
};

describe("Payment connection schema", () => {
  it("accepts a valid connection", () => {
    expect(paymentConnectionSchema.safeParse(validConnection).success).toBe(true);
  });

  it("accepts a valid connection response", () => {
    expect(
      paymentConnectionsResponseSchema.safeParse({
        connections: [validConnection],
      }).success
    ).toBe(true);
  });

  it("rejects an invalid connection UUID", () => {
    expect(
      paymentConnectionSchema.safeParse({
        ...validConnection,
        id: "invalid-id",
      }).success
    ).toBe(false);
  });

  it("rejects an unsupported status", () => {
    expect(
      paymentConnectionSchema.safeParse({
        ...validConnection,
        status: "authorized",
      }).success
    ).toBe(false);
  });

  it("rejects missing required fields", () => {
    const { business_id, ...incomplete } = validConnection;

    expect(paymentConnectionSchema.safeParse(incomplete).success).toBe(false);
  });

  it("rejects unexpected credential fields", () => {
    expect(
      paymentConnectionSchema.safeParse({
        ...validConnection,
        vault_secret_id: "secret-reference",
      }).success
    ).toBe(false);
  });

  it("rejects an invalid connection date", () => {
    expect(
      paymentConnectionSchema.safeParse({
        ...validConnection,
        connected_at: "not-a-date",
      }).success
    ).toBe(false);
  });
});
