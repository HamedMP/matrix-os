import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  RABBIT_SLIDERS, RabbitPatchRequestSchema, RabbitTraitChipsSchema, deriveLifeEvents, sliderBandPhrase,
} from "../../../packages/contracts/src/rabbits/index.js";

describe("trait sliders (FR-8, FR-38)", () => {
  it("names each band for aria-valuetext", () => {
    expect([0, 15, 16, 40, 41, 59, 60, 84, 85, 100].map((value) => sliderBandPhrase("careful_bold", value))).toEqual([
      "Very careful", "Very careful", "Mostly careful", "Mostly careful", "Balanced", "Balanced", "Mostly bold", "Mostly bold", "Very bold", "Very bold",
    ]);
    expect(sliderBandPhrase("asks_does", 90)).toBe("Very just does it");
  });

  it("gives every slider value a phrase", () => {
    fc.assert(fc.property(fc.constantFrom(...RABBIT_SLIDERS.map((slider) => slider.key)), fc.integer({ min: 0, max: 100 }), (key, value) => {
      expect(sliderBandPhrase(key, value).length).toBeGreaterThan(0);
    }));
  });

  it("caps trait chips at 5 unique short labels", () => {
    expect(RabbitTraitChipsSchema.safeParse(["Tidy", "Curious", "Patient"]).success).toBe(true);
    expect(RabbitTraitChipsSchema.safeParse(["a", "b", "c", "d", "e", "f"]).success).toBe(false);
    expect(RabbitTraitChipsSchema.safeParse(["Tidy", "TIDY"]).success).toBe(false);
    expect(RabbitTraitChipsSchema.safeParse(["<script>"]).success).toBe(false);
  });

  it("never accepts authority fields in a profile patch", () => {
    for (const key of ["autonomy", "grants", "tools", "dailyBudgetMicroUsd", "actionOverrides"]) {
      expect(RabbitPatchRequestSchema.safeParse({ baseRevision: 1, [key]: "full" }).success, key).toBe(false);
    }
  });
});

describe("life events (FR-5)", () => {
  it("adds First week only after seven days", () => {
    const createdAt = "2026-12-01T00:00:00.000Z";
    expect(deriveLifeEvents({ createdAt, now: new Date("2026-12-07T23:59:59.000Z") }).map((event) => event.kind)).toEqual(["hatched"]);
    expect(deriveLifeEvents({ createdAt, now: new Date("2026-12-08T00:00:00.000Z") }).map((event) => event.kind)).toEqual(["first_week", "hatched"]);
  });
});
