import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { BillingOffersSchema, FREE_OFFER_STATES } from "@matrix-os/contracts/lifecycle";

// Spec 2792 LC-5: the offers response is the only signal that swaps the Free card.
// Fault caught: an unknown state or extra field reaching a renderer.
describe("BillingOffersSchema", () => {
  it("round-trips every valid offer", () => {
    fc.assert(fc.property(
      fc.constantFrom(...FREE_OFFER_STATES),
      fc.constantFrom("current" as const, "studio-v2" as const),
      fc.date({ min: new Date("2020-01-01"), max: new Date("2040-01-01"), noInvalidDate: true }),
      (state, catalog, at) => {
        const value = { free: { state, region: "eu" as const }, catalog, observedAt: at.toISOString() };
        expect(BillingOffersSchema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
      },
    ));
  });

  it("refuses unknown states and extra fields", () => {
    const observedAt = new Date().toISOString();
    expect(BillingOffersSchema.safeParse({ free: { state: "maybe", region: "eu" }, catalog: "current", observedAt }).success).toBe(false);
    expect(BillingOffersSchema.safeParse({ free: { state: "open", region: "eu" }, catalog: "bigger", observedAt }).success).toBe(false);
    expect(BillingOffersSchema.safeParse({ free: { state: "open", region: "eu", note: "x" }, observedAt }).success).toBe(false);
  });
});
