import "server-only";

export type SquareEnvironment = "sandbox" | "production";

export interface SquarePayment {
  id: string;
  locationId: string;
  orderId: string | null;
  customerId: string | null;
  status: string;
  amountMinor: number;
  refundedAmountMinor: number;
  currency: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export class SquarePaymentError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "INVALID_INPUT"
      | "NOT_FOUND"
      | "PROVIDER_ERROR"
      | "INVALID_RESPONSE"
  ) {
    super(message);
    this.name = "SquarePaymentError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readMoney(
  value: unknown,
  field: string
): { amount: number; currency: string } {
  if (!isRecord(value)) {
    throw new SquarePaymentError(
      `Square returned an invalid ${field} value.`,
      "INVALID_RESPONSE"
    );
  }

  const amount = value.amount;
  const currency = value.currency;

  if (
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    typeof currency !== "string" ||
    !/^[A-Z]{3}$/.test(currency)
  ) {
    throw new SquarePaymentError(
      `Square returned an invalid ${field} value.`,
      "INVALID_RESPONSE"
    );
  }

  return { amount, currency };
}

export async function getSquarePayment(
  accessToken: string,
  environment: SquareEnvironment,
  paymentId: string
): Promise<SquarePayment> {
  if (
    typeof accessToken !== "string" ||
    !accessToken.trim() ||
    typeof paymentId !== "string" ||
    !paymentId.trim() ||
    paymentId.length > 192 ||
    !["sandbox", "production"].includes(environment)
  ) {
    throw new SquarePaymentError(
      "Square payment retrieval input is invalid.",
      "INVALID_INPUT"
    );
  }

  const host =
    environment === "sandbox"
      ? "https://connect.squareupsandbox.com"
      : "https://connect.squareup.com";

  let response: Response;

  try {
    response = await fetch(
      `${host}/v2/payments/${encodeURIComponent(paymentId)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Square-Version": "2026-12-16",
          Accept: "application/json",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      }
    );
  } catch {
    throw new SquarePaymentError(
      "Square payment retrieval is temporarily unavailable.",
      "PROVIDER_ERROR"
    );
  }

  if (response.status === 404) {
    throw new SquarePaymentError(
      "The requested Square payment was not found.",
      "NOT_FOUND"
    );
  }

  if (!response.ok) {
    throw new SquarePaymentError(
      "Square could not retrieve the payment.",
      "PROVIDER_ERROR"
    );
  }

  let payload: unknown;

  try {
    payload = await response.json();
  } catch {
    throw new SquarePaymentError(
      "Square returned an invalid payment response.",
      "INVALID_RESPONSE"
    );
  }

  if (!isRecord(payload) || !isRecord(payload.payment)) {
    throw new SquarePaymentError(
      "Square returned an invalid payment response.",
      "INVALID_RESPONSE"
    );
  }

  const payment = payload.payment;

  if (
    typeof payment.id !== "string" ||
    !payment.id.trim() ||
    payment.id !== paymentId ||
    typeof payment.location_id !== "string" ||
    !payment.location_id.trim() ||
    typeof payment.status !== "string" ||
    !payment.status.trim()
  ) {
    throw new SquarePaymentError(
      "Square returned an invalid payment response.",
      "INVALID_RESPONSE"
    );
  }

  const amount = readMoney(payment.amount_money, "payment amount");
  const refunded =
    payment.refunded_money == null
      ? { amount: 0, currency: amount.currency }
      : readMoney(payment.refunded_money, "refunded amount");

  if (refunded.currency !== amount.currency) {
    throw new SquarePaymentError(
      "Square returned inconsistent payment currency data.",
      "INVALID_RESPONSE"
    );
  }

  const optionalId = (value: unknown): string | null =>
    typeof value === "string" && value.trim() ? value : null;

  const optionalTimestamp = (value: unknown): string | null => {
    if (value == null) return null;
    if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
      throw new SquarePaymentError(
        "Square returned an invalid payment timestamp.",
        "INVALID_RESPONSE"
      );
    }
    return value;
  };

  return {
    id: payment.id,
    locationId: payment.location_id,
    orderId: optionalId(payment.order_id),
    customerId: optionalId(payment.customer_id),
    status: payment.status,
    amountMinor: amount.amount,
    refundedAmountMinor: refunded.amount,
    currency: amount.currency,
    createdAt: optionalTimestamp(payment.created_at),
    updatedAt: optionalTimestamp(payment.updated_at),
  };
}
