import { z } from "zod";

export const paymentConnectionSchema = z.object({
  id: z.string().uuid(),
  business_id: z.string().uuid(),
  provider: z.string().min(1),
  status: z.enum(["pending", "connected", "error", "disconnected"]),
  external_account_id: z.string().nullable(),
  connected_at: z.string().datetime({ offset: true }).nullable(),
  disconnected_at: z.string().datetime({ offset: true }).nullable(),
}).strict();

export const paymentConnectionsResponseSchema = z.object({
  connections: z.array(paymentConnectionSchema),
}).strict();

export type PaymentConnectionRow = z.infer<
  typeof paymentConnectionSchema
>;
