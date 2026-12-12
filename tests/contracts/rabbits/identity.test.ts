import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MASCOT_ACCESSORIES, MASCOT_EARS, MASCOT_EYES, MASCOT_FUR_COLOURS,
} from "../../../packages/brand/src/mascot/index.js";
import {
  MATRIX_RABBIT_ID, RABBIT_ACCESSORIES, RABBIT_EARS, RABBIT_EYES, RABBIT_FUR_COLOURS, RabbitHandleSchema, RabbitIdSchema,
  RabbitLookSchema, deriveRabbitHandle, lookFromSeed,
} from "../../../packages/contracts/src/rabbits/index.js";

describe("rabbit look contract", () => {
  it("accepts exactly the brand mascot sets the renderer can draw", () => {
    expect(RABBIT_FUR_COLOURS).toEqual(MASCOT_FUR_COLOURS);
    expect(RABBIT_EARS).toEqual(MASCOT_EARS);
    expect(RABBIT_EYES).toEqual(MASCOT_EYES);
    expect(RABBIT_ACCESSORIES).toEqual(MASCOT_ACCESSORIES);
  });

  it("parses every look the backfill derives from a legacy seed", () => {
    fc.assert(fc.property(fc.stringMatching(/^[a-f0-9]{16,64}$/), (seed) => {
      expect(RabbitLookSchema.safeParse(lookFromSeed(seed)).success).toBe(true);
    }));
  });
});

describe("rabbit handles (FR-37)", () => {
  it("derives a readable slug and skips taken and reserved handles", () => {
    expect(deriveRabbitHandle("Pixel", new Set())).toBe("pixel");
    expect(deriveRabbitHandle("Pixel", new Set(["pixel"]))).toBe("pixel-2");
    expect(deriveRabbitHandle("Ünïcode Rabbit!!", new Set())).toBe("unicode-rabbit");
    expect(deriveRabbitHandle("🐇", new Set())).toBe("rabbit-2");
    expect(deriveRabbitHandle("Matrix", new Set())).toBe("matrix-2");
  });

  it("always returns a valid handle that is not taken", () => {
    fc.assert(fc.property(fc.string({ maxLength: 120 }), fc.uniqueArray(fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,31}$/), { maxLength: 30 }), (name, taken) => {
      const all = new Set(taken);
      const handle = deriveRabbitHandle(name, all);
      expect(RabbitHandleSchema.safeParse(handle).success).toBe(true);
      expect(all.has(handle)).toBe(false);
    }));
  });

  it("keeps The rabbit's record id a valid bot id", () => {
    expect(RabbitIdSchema.safeParse(MATRIX_RABBIT_ID).success).toBe(true);
  });
});
