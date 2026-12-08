/**
 * Checkout refusals a buyer can act on (spec 2792 LC-3, Hamed 2026-12-08),
 * in the words Web and Electron both show. Keyed by the platform's error code;
 * anything else keeps the surface's generic message.
 */
const CHECKOUT_REFUSALS: Readonly<Record<string, string>> = {
  builder_waitlist: "Builder is full right now. It's available soon: join the waitlist and we'll tell you when a computer is free.",
  plan_unavailable: "64 GB computers are by request. Contact us and we'll set one up.",
  plan_unavailable_in_region: "This plan isn't offered in that region. Pick another region.",
};

export function checkoutRefusalMessage(body: unknown): { code: string; message: string } | null {
  if (!body || typeof body !== "object") return null;
  const record = body as { error?: unknown; code?: unknown };
  const code = typeof record.error === "string" ? record.error : typeof record.code === "string" ? record.code : null;
  if (!code || !Object.hasOwn(CHECKOUT_REFUSALS, code)) return null;
  return { code, message: CHECKOUT_REFUSALS[code]! };
}
