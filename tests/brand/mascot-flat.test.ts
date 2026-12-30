import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MASCOT_ACCESSORIES, MASCOT_EARS, MASCOT_EYES, MASCOT_FLAT_STATES, MASCOT_FUR_COLOURS,
  composeFlatRabbit, mascotAccent, mascotFur, type MascotLook,
} from "../../packages/brand/src/mascot/index.js";
import { MATRIX_RABBIT_LOOK, lookFromSeed } from "../../packages/contracts/src/rabbits/index.js";

const look = (overrides: Partial<MascotLook> = {}): MascotLook => ({ colour: "sky", ears: "long", eyes: "wink", accessory: "beret", ...overrides });
const lookArb = fc.record({
  colour: fc.constantFrom(...MASCOT_FUR_COLOURS), ears: fc.constantFrom(...MASCOT_EARS),
  eyes: fc.constantFrom(...MASCOT_EYES), accessory: fc.constantFrom(...MASCOT_ACCESSORIES),
});

describe("Mascot/Rabbit flat composition (76-C)", () => {
  it("locks offline to grey fur, droop ears and sleepy eyes, whatever the look", () => {
    fc.assert(fc.property(lookArb, (value) => {
      const composed = composeFlatRabbit(value, "offline");
      expect(composed.parts).toMatchObject({ fur: mascotAccent.offlineFur, ears: "droop", eyes: "sleepy" });
      const body = composed.shapes.find((shape) => shape.kind === "ellipse");
      expect(body && body.fill).toBe(mascotAccent.offlineFur);
    }));
  });

  it("locks done to happy eyes and keeps the rabbit's own fur and ears", () => {
    fc.assert(fc.property(lookArb, (value) => {
      const composed = composeFlatRabbit(value, "done");
      expect(composed.parts).toMatchObject({ fur: mascotFur[value.colour], ears: value.ears, eyes: "happy" });
    }));
  });

  it("never recolours fur for a living state and badges only working, needs-you and done", () => {
    for (const state of MASCOT_FLAT_STATES) {
      const composed = composeFlatRabbit(look(), state);
      const badge = composed.shapes.find((shape) => shape.kind === "circle" && shape.cx === 40);
      expect(Boolean(badge), state).toBe(state === "working" || state === "needs_you" || state === "done");
      if (state !== "offline") expect(composed.parts.fur).toBe(mascotFur.sky);
    }
  });

  it("puts Cream on a forest chip on light surfaces only", () => {
    expect(composeFlatRabbit(look({ colour: "cream" }), "idle", "light").chip).toBe(mascotAccent.forest);
    expect(composeFlatRabbit(look({ colour: "cream" }), "idle", "dark").chip).toBeNull();
    expect(composeFlatRabbit(look({ colour: "sky" }), "idle", "light").chip).toBeNull();
  });

  it("draws eyes in cream on Navy so they stay visible", () => {
    const composed = composeFlatRabbit(look({ colour: "navy", accessory: "none" }), "idle");
    const eyeFills = composed.shapes.slice(-2).map((shape) => "fill" in shape ? shape.fill : undefined);
    expect(eyeFills).toEqual([mascotFur.cream, mascotFur.cream]);
  });

  it("gives the rabbit its Cream look with the coral bow tie", () => {
    expect(MATRIX_RABBIT_LOOK).toMatchObject({ colour: "cream", accessory: "bow_tie" });
    const composed = composeFlatRabbit(MATRIX_RABBIT_LOOK, "idle");
    expect(composed.shapes.some((shape) => "fill" in shape && shape.fill === mascotAccent.noseCoral)).toBe(true);
  });

  it("derives a stable look from a seed that never claims the rabbit's signature", () => {
    fc.assert(fc.property(fc.stringMatching(/^[a-f0-9]{16,64}$/), (seed) => {
      const first = lookFromSeed(seed);
      expect(lookFromSeed(seed)).toEqual(first);
      expect(first.colour).not.toBe("cream");
      expect(first.accessory).not.toBe("bow_tie");
    }));
  });

  it("keeps raw hex colours inside tokens.ts only", () => {
    const dir = join(__dirname, "../../packages/brand/src/mascot");
    const offenders = readdirSync(dir).filter((file) => file !== "tokens.ts")
      .filter((file) => /#[0-9a-fA-F]{3,8}\b/.test(readFileSync(join(dir, file), "utf8")));
    expect(offenders).toEqual([]);
  });
});
