
export type Customer = {
  id: string;
  name: string;
  email: string;
  accountStatus: "active" | "suspended";
  verified: boolean;
};

// ----------------------------------
// CUSTOMER DATABASE (MOCK)
// ----------------------------------

const customers: Customer[] = [
  {
    id: "CUS-1001",
    name: "John Smith",
    email: "john@example.com",
    accountStatus: "active",
    verified: true,
  },
  {
    id: "CUS-1002",
    name: "Sarah Johnson",
    email: "sarah@example.com",
    accountStatus: "suspended",
    verified: false,
  },
];

// ----------------------------------
// CUSTOMER VERIFICATION TOOL
// ----------------------------------

export async function verifyCustomer(customerId: string) {
  const customer = customers.find(
    (item) => item.id === customerId
  );

  if (!customer) {
    return {
      success: false,
      message: "Customer not found.",
      customer: null,
    };
  }

  if (
    !customer.verified ||
    customer.accountStatus !== "active"
  ) {
    return {
      success: false,
      message:
        "Customer verification failed. Human review may be required.",
      customer: null,
    };
  }

  return {
    success: true,
    message: "Customer successfully verified.",
    customer,
  };
}

// ----------------------------------
// SUBSCRIPTION DATABASE (MOCK)
// ----------------------------------

export type Subscription = {
  customerId: string;
  plan: "Basic" | "Pro" | "Enterprise";
  status: "active" | "cancelled" | "past_due";
  monthlyPrice: number;
};

const subscriptions: Subscription[] = [
  {
    customerId: "CUS-1001",
    plan: "Pro",
    status: "active",
    monthlyPrice: 29,
  },
  {
    customerId: "CUS-1002",
    plan: "Basic",
    status: "past_due",
    monthlyPrice: 9,
  },
];

// ----------------------------------
// SUBSCRIPTION LOOKUP TOOL
// ----------------------------------

export async function getSubscription(customerId: string) {
  const subscription = subscriptions.find(
    (item) => item.customerId === customerId
  );

  if (!subscription) {
    return {
      success: false,
      message: "No subscription found for this customer.",
      subscription: null,
    };
  }

  return {
    success: true,
    message: "Subscription retrieved successfully.",
    subscription,
  };
}

// ----------------------------------
// REFUND DATABASE (MOCK)
// ----------------------------------

export type RefundOrder = {
  orderId: string;
  customerId: string;
  amount: number;
  daysSincePurchase: number;
  paymentStatus: "paid" | "pending";
};

const refundOrders: RefundOrder[] = [
  {
    orderId: "ORD-5001",
    customerId: "CUS-1001",
    amount: 29,
    daysSincePurchase: 5,
    paymentStatus: "paid",
  },
  {
    orderId: "ORD-5003",
    customerId: "CUS-1001",
    amount: 29,
    daysSincePurchase: 40,
    paymentStatus: "paid",
  },
  {
    orderId: "ORD-5002",
    customerId: "CUS-1002",
    amount: 9,
    daysSincePurchase: 40,
    paymentStatus: "paid",
  },
];

// ----------------------------------
// REFUND VALIDATION TOOL
// ----------------------------------

export async function processRefund(
  customerId: string,
  orderId: string,
  options: {
    requireVerifiedCustomer?: boolean;
    requirePaidOrder?: boolean;
  } = {}
) {
  const {
    requireVerifiedCustomer = true,
    requirePaidOrder = true,
  } = options;
  // Confirm that the order belongs to this customer.
  const order = refundOrders.find(
    (item) =>
      item.orderId === orderId &&
      item.customerId === customerId
  );

  if (!order) {
    return {
      success: false,
      message: "Order not found for this customer.",
      refund: null,
    };
  }

  // Apply the business-configured customer verification requirement.
  if (requireVerifiedCustomer) {
    const verification = await verifyCustomer(customerId);

    if (!verification.success) {
      return {
        success: false,
        message: "Customer verification failed.",
        refund: null,
      };
    }
  }

  // Apply the business-configured payment requirement.
  if (requirePaidOrder && order.paymentStatus !== "paid") {
    return {
      success: false,
      message: "Payment has not been completed.",
      refund: null,
    };
  }

  // Validation succeeded. Do not approve a refund here.
  // The business-specific refund policy must make that decision.
  return {
    success: true,
    message: [
      requireVerifiedCustomer ? "Customer verified" : "Customer verification not required",
      "order ownership confirmed",
      requirePaidOrder ? "payment completed" : "payment requirement not enforced",
      "refund policy evaluation is required",
    ].join(", ") + ".",
    refund: {
      orderId: order.orderId,
      amount: order.amount,
      daysSincePurchase: order.daysSincePurchase,
      status: "validated" as const,
    },
  };
}

// ----------------------------------
// HUMAN ESCALATION TOOL
// ----------------------------------

import { createEscalation, type EscalationReason } from "@/lib/escalations/create-escalation";

export type { EscalationReason };

export async function escalateToHuman(
  businessId: string,
  conversationId: string,
  reason: EscalationReason,
  details: string
) {
  return createEscalation({
    businessId,
    conversationId,
    reason,
    details,
  });
}

// ----------------------------------
// CONTRACT STATUS TYPE
// ----------------------------------

export type ContractStatus = {
  customerId: string;
  status: "active" | "expired" | "terminated";
  contractType: "monthly" | "annual";
  renewalDate: string | null;
};

// ----------------------------------
// CONTRACT DATABASE (MOCK)
// ----------------------------------

const contracts: ContractStatus[] = [
  {
    customerId: "CUS-1001",
    status: "active",
    contractType: "annual",
    renewalDate: "2027-06-30",
  },
  {
    customerId: "CUS-1002",
    status: "expired",
    contractType: "monthly",
    renewalDate: null,
  },
];

// ----------------------------------
// CONTRACT STATUS TOOL
// ----------------------------------

export async function getContractStatus(customerId: string) {
  const contract = contracts.find(
    (item) => item.customerId === customerId
  );

  if (!contract) {
    return {
      success: false,
      message: "No contract found for this customer.",
      contract: null,
    };
  }

  return {
    success: true,
    message: "Contract status retrieved successfully.",
    contract,
  };
}
