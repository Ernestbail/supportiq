import { NextRequest, NextResponse } from "next/server";
import {
  retrieveSquarePayment,
  SquarePaymentRetrievalError,
} from "@/lib/payments/square/retrieve-payment";

function jsonResponse(
  body: Record<string, unknown>,
  status = 200
) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store, no-cache, max-age=0",
      Pragma: "no-cache",
      Vary: "Cookie",
    },
  });
}

export async function GET(request: NextRequest) {
  const businessId = request.nextUrl.searchParams.get("businessId") ?? "";
  const connectionId = request.nextUrl.searchParams.get("connectionId") ?? "";
  const paymentId = request.nextUrl.searchParams.get("paymentId") ?? "";

  try {
    const payment = await retrieveSquarePayment({
      businessId,
      connectionId,
      externalPaymentId: paymentId,
    });

    return jsonResponse({ payment });
  } catch (error) {
    if (error instanceof SquarePaymentRetrievalError) {
      switch (error.code) {
        case "INVALID_INPUT":
          return jsonResponse({ error: "Invalid payment request." }, 400);
        case "NOT_AUTHORIZED":
          return jsonResponse({ error: "Access to this payment is not authorized." }, 403);
        case "PAYMENT_NOT_FOUND":
          return jsonResponse({ error: "Payment not found." }, 404);
        case "CONNECTION_UNAVAILABLE":
          return jsonResponse({ error: "Payment connection is unavailable." }, 409);
        case "CREDENTIAL_ERROR":
        case "TOKEN_INVALID":
          return jsonResponse({ error: "Payment connection requires attention." }, 409);
        case "DATABASE_ERROR":
          return jsonResponse({ error: "Payment authorization is temporarily unavailable." }, 503);
        case "PROVIDER_ERROR":
        case "INVALID_RESPONSE":
          return jsonResponse({ error: "Unable to retrieve payment from provider." }, 502);
      }
    }

    return jsonResponse({ error: "An unexpected error occurred." }, 500);
  }
}
