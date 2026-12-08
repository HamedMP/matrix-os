import { MATRIX_BUILDER_WAITLIST_CONTACT } from "@matrix-os/contracts";

export interface CheckoutMessage {
  message: string;
  contact?: { label: string; email: string; href: string };
}

/**
 * Checkout refusals a buyer can act on (spec 2792 LC-3, Hamed 2026-12-08),
 * in the words Web and Electron both show. Keyed by the platform's error code;
 * anything else keeps the surface's generic message.
 */
const CHECKOUT_REFUSALS: Readonly<Record<string, CheckoutMessage>> = {
  builder_waitlist: {
    message: "Builder is full right now. We’ll let you know when a computer is available.",
    contact: MATRIX_BUILDER_WAITLIST_CONTACT,
  },
  plan_unavailable: { message: "64 GB computers are by request. Contact us and we'll set one up." },
  plan_unavailable_in_region: { message: "This plan isn't offered in that region. Pick another region." },
};

export function checkoutRefusalMessage(body: unknown): ({ code: string } & CheckoutMessage) | null {
  if (!body || typeof body !== "object") return null;
  const record = body as { error?: unknown; code?: unknown };
  const code = typeof record.error === "string" ? record.error : typeof record.code === "string" ? record.code : null;
  if (!code || !Object.hasOwn(CHECKOUT_REFUSALS, code)) return null;
  return { code, ...CHECKOUT_REFUSALS[code]! };
}
