export type PublicHandoffStatus =
  | "awaiting_name"
  | "awaiting_email"
  | "awaiting_phone"
  | "ready"
  | "declined"
  | "completed";

export type PublicHandoffState = {
  status: PublicHandoffStatus;
  requestedAt: string;
  nameDeclined?: boolean;
  emailDeclined?: boolean;
};

export type PublicHandoffContact = {
  customerName: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
};

export type PublicHandoffResult = {
  state: PublicHandoffState;
  contact: PublicHandoffContact;
  reply: string | null;
  shouldEscalate: boolean;
};

export const HUMAN_REQUEST_PATTERN =
  /\b(speak to|talk to|connect me to|transfer me to|let me speak to|let me talk to)\b.{0,40}\b(human|person|representative|agent|support)\b|\b(live agent|human representative|real person|human support representative)\b/i;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DECLINE_REGEX =
  /\b(no|no thanks|no thank you|prefer not|rather not|don't want|do not want|decline|skip|anonymous|not comfortable)\b/i;

function cleanName(value: string): string | null {
  const name = value
    .trim()
    .replace(/^(my name is|i am|i'm|name:)\s*/i, "")
    .replace(/[.,!?]+$/, "")
    .trim();

  if (
    name.length < 2 ||
    name.length > 100 ||
    /[@\d]/.test(name) ||
    DECLINE_REGEX.test(name)
  ) return null;

  return name;
}

function extractEmail(value: string): string | null {
  const match = value.match(
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i
  );

  return match && EMAIL_REGEX.test(match[0])
    ? match[0].toLowerCase()
    : null;
}

function extractPhone(value: string): string | null {
  const match = value.match(/(?:\+?\d[\d\s().-]{5,}\d)/);
  if (!match) return null;

  const phone = match[0].trim();
  return phone.replace(/\D/g, "").length >= 7 ? phone : null;
}

function nextStatus(
  contact: PublicHandoffContact,
  requireContact: boolean
): PublicHandoffStatus {
  if (!requireContact) return "ready";
  if (!contact.customerName) return "awaiting_name";
  if (!contact.customerEmail) return "awaiting_email";
  return "ready";
}

export function startPublicHandoff(options: {
  requireContact: boolean;
  phoneOptional: boolean;
  existingContact: PublicHandoffContact;
}): PublicHandoffResult {
  const contact = { ...options.existingContact };
  const status = nextStatus(contact, options.requireContact);

  const state: PublicHandoffState = {
    status,
    requestedAt: new Date().toISOString(),
  };

  let reply: string | null = null;

  if (status === "awaiting_name") {
    reply =
      "I'd be happy to connect you with our support team. What name should I use for your request? You can decline to share it.";
  } else if (status === "awaiting_email") {
    reply =
      "What email address can our support team use to follow up? You can decline to share it.";
  } else if (status === "ready" && options.requireContact && !options.phoneOptional && !contact.customerPhone) {
    state.status = "awaiting_phone";
    reply = "What phone number can our support team use to contact you?";
  }

  return {
    state,
    contact,
    reply,
    shouldEscalate: state.status === "ready",
  };
}

export function advancePublicHandoff(
  state: PublicHandoffState,
  message: string,
  existingContact: PublicHandoffContact,
  options: {
    requireContact: boolean;
    phoneOptional: boolean;
  }
): PublicHandoffResult {
  const contact = { ...existingContact };
  const answer = message.trim();
  const declined = DECLINE_REGEX.test(answer);

  if (state.status === "awaiting_name") {
    if (declined) {
      return {
        state: { ...state, status: "awaiting_email", nameDeclined: true },
        contact,
        reply:
          "No problem. What email address can our support team use to follow up? You can decline to share that too.",
        shouldEscalate: false,
      };
    }

    const name = cleanName(answer);
    if (!name) {
      return {
        state,
        contact,
        reply: "Please provide your name, or let me know if you'd prefer not to share it.",
        shouldEscalate: false,
      };
    }

    contact.customerName = name;
    return {
      state: { ...state, status: "awaiting_email" },
      contact,
      reply:
        "Thank you. What email address can our support team use to follow up? A phone number is optional.",
      shouldEscalate: false,
    };
  }

  if (state.status === "awaiting_email") {
    if (declined) {
      if (!options.phoneOptional) {
        return {
          state: { ...state, status: "declined", emailDeclined: true },
          contact,
          reply: null,
          shouldEscalate: true,
        };
      }

      return {
        state: { ...state, status: "declined", emailDeclined: true },
        contact,
        reply: null,
        shouldEscalate: true,
      };
    }

    const email = extractEmail(answer);
    if (!email) {
      return {
        state,
        contact,
        reply: "Please provide a valid email address, or let me know if you'd prefer not to share it.",
        shouldEscalate: false,
      };
    }

    contact.customerEmail = email;
    contact.customerPhone = extractPhone(answer);

    if (!options.phoneOptional && !contact.customerPhone) {
      return {
        state: { ...state, status: "awaiting_phone" },
        contact,
        reply: "What phone number can our support team use to contact you?",
        shouldEscalate: false,
      };
    }

    return {
      state: { ...state, status: "ready" },
      contact,
      reply: null,
      shouldEscalate: true,
    };
  }

  if (state.status === "awaiting_phone") {
    if (declined) {
      return {
        state: { ...state, status: "declined" },
        contact,
        reply: null,
        shouldEscalate: true,
      };
    }

    const phone = extractPhone(answer);
    if (!phone) {
      return {
        state,
        contact,
        reply: "Please provide a valid phone number, or let me know if you'd prefer not to share it.",
        shouldEscalate: false,
      };
    }

    contact.customerPhone = phone;
    return {
      state: { ...state, status: "ready" },
      contact,
      reply: null,
      shouldEscalate: true,
    };
  }

  return {
    state,
    contact,
    reply: null,
    shouldEscalate:
      state.status === "ready" || state.status === "declined",
  };
}
