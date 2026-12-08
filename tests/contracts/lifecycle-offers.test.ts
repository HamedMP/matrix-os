import { describe, expect, it } from "vitest";

import { BillingOffersSchema, FREE_OFFER_STATES } from "@matrix-os/contracts/lifecycle";
import { forAll, pick } from "../platform/lifecycle/seeded-property.js";

// Spec 2792 LC-5: the offers response is the only signal that swaps the Free card.
// Fault caught: an unknown state or extra field reaching a renderer.
describe("BillingOffersSchema", () => {
  it("round-trips every valid offer", () => {
    forAll(
      (random) => ({
        free: { state: pick(random, FREE_OFFER_STATES), region: "eu" as const },
        observedAt: new Date(Date.UTC(2020, 0, 1) + Math.floor(random() * 20 * 365 * 86_400_000)).toISOString(),
      }),
      (value) => {
        expect(BillingOffersSchema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
      },
    );
  });

  it("refuses unknown states and extra fields", () => {
    expect(BillingOffersSchema.safeParse({ free: { state: "maybe", region: "eu" }, observedAt: new Date().toISOString() }).success).toBe(false);
    expect(BillingOffersSchema.safeParse({ free: { state: "open", region: "eu", note: "x" }, observedAt: new Date().toISOString() }).success).toBe(false);
  });
});
