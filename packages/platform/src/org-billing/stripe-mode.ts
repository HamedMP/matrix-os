/**
 * Which Stripe key org billing may use (WS-15 review R7; coordinator: test mode only for now).
 * Org billing is wired only with a test-mode secret key; a live key, or none, leaves it off, so the
 * payer approval answers "unavailable" and no real charge can be set up.
 */
import { createStripeBillingClient } from "../stripe-billing.js";
import type { OrgBillingStripe } from "./accounts.js";

export function isStripeTestKey(key: string | undefined): key is string {
  return typeof key === "string" && /^(sk|rk)_test_[A-Za-z0-9]+$/.test(key);
}

export function orgBillingStripeOption(env: Readonly<Record<string, string | undefined>>): { orgBillingStripe?: OrgBillingStripe } {
  const key = env.STRIPE_SECRET_KEY;
  if (!isStripeTestKey(key)) {
    if (key) console.warn("[org-billing] off: org billing runs only with a Stripe test-mode key for now");
    return {};
  }
  return { orgBillingStripe: createStripeBillingClient({ secretKey: key }) as OrgBillingStripe };
}
