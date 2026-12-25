/**
 * Provider-independent payment contracts for SupportIQ.
 *
 * These contracts contain no provider SDK dependencies.
 * Provider credentials must never be exposed through these types.
 */

export type PaymentProviderKey =
  | "square"
  | "stripe"
  | "manual";

export type PaymentConnectionStatus =
  | "pending"
  | "connected"
  | "error"
  | "disconnected";

export type PaymentStatus =
  | "pending"
  | "authorized"
  | "paid"
  | "partially_refunded"
  | "refunded"
  | "failed"
  | "cancelled"
  | "unknown";

export type RefundStatus =
  | "pending"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "unknown";

export interface PaymentConnection {
  id: string;
  businessId: string;
  provider: PaymentProviderKey | string;
  status: PaymentConnectionStatus;
  externalAccountId: string | null;
  connectedAt: string | null;
  disconnectedAt: string | null;
}

export interface PaymentReference {
  businessId: string;
  connectionId: string;
  externalPaymentId: string;
}

export interface PaymentRecord {
  provider: string;
  externalPaymentId: string;
  externalOrderId: string | null;
  externalCustomerId: string | null;
  status: PaymentStatus;
  amountMinor: number;
  refundedAmountMinor: number;
  currency: string;
  paidAt: string | null;
}

export interface RefundReference {
  businessId: string;
  connectionId: string;
  externalRefundId: string;
}

export interface RefundRecord {
  provider: string;
  externalRefundId: string;
  externalPaymentId: string;
  status: RefundStatus;
  amountMinor: number;
  currency: string;
  createdAt: string | null;
}

export interface CreateRefundInput {
  businessId: string;
  connectionId: string;
  externalPaymentId: string;
  amountMinor: number;
  currency: string;
  idempotencyKey: string;
  reason?: string;
}

export interface PaymentProviderCapabilities {
  canRetrievePayments: boolean;
  canRetrieveRefunds: boolean;
  canCreateRefunds: boolean;
  supportsIdempotency: boolean;
}

/**
 * Common interface implemented by each payment provider adapter.
 *
 * Creating refunds is deliberately part of the contract only.
 * It must not be called until SupportIQ's approval, authorization,
 * idempotency, and audit controls are implemented.
 */
export interface PaymentProviderAdapter {
  readonly provider: string;

  getCapabilities(): PaymentProviderCapabilities;

  getPayment(
    reference: PaymentReference
  ): Promise<PaymentRecord>;

  getRefund(
    reference: RefundReference
  ): Promise<RefundRecord>;

  createRefund(
    input: CreateRefundInput
  ): Promise<RefundRecord>;
}
