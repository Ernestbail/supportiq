import { z } from "zod";

export const workflowConfigurationSchema = z.object({
  schemaVersion: z.literal(1),

  eligibility: z.object({
    enabled: z.boolean(),
    windowDays: z.number().int().positive().nullable(),
    requirePaidOrder: z.boolean(),
    requireVerifiedCustomer: z.boolean(),
  }).strict(),

  approval: z.object({
    mode: z.literal("human_required"),
  }).strict(),

  execution: z.object({
    mode: z.literal("manual_only"),
  }).strict(),

  escalation: z.object({
    enabled: z.boolean(),
    onIneligibleRequest: z.boolean(),
    onValidationFailure: z.boolean(),
    onCustomerRequest: z.boolean(),
  }).strict(),
}).strict();

export type WorkflowConfiguration = z.infer<
  typeof workflowConfigurationSchema
>;
