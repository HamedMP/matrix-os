import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MASCOT_ACCESSORIES, MASCOT_EARS, MASCOT_EYES, MASCOT_FUR_COLOURS, MASCOT_HEADS, resolveMascotAsset, type MascotLook,
} from "../../packages/brand/src/mascot/index.js";
import { MATRIX_RABBIT_LOOK, RABBIT_SEED_LOOKS } from "../../packages/contracts/src/rabbits/index.js";

const headsDir = join(__dirname, "../../packages/brand/assets/mascot/heads");
const lookArb = fc.record({
  colour: fc.constantFrom(...MASCOT_FUR_COLOURS), ears: fc.constantFrom(...MASCOT_EARS),
  eyes: fc.constantFrom(...MASCOT_EYES), accessory: fc.constantFrom(...MASCOT_ACCESSORIES),
});

describe("plush head assets (76-H)", () => {
  it("has one head per fur colour, each 8 KB or less, embedded from the shipped file", () => {
    expect(Object.keys(MASCOT_HEADS).sort()).toEqual([...MASCOT_FUR_COLOURS].sort());
    for (const colour of MASCOT_FUR_COLOURS) {
      const file = join(headsDir, `${colour.replace("_", "-")}.webp`);
      const bytes = readFileSync(file);
      expect(bytes.length, colour).toBeLessThanOrEqual(8 * 1024);
      expect(MASCOT_HEADS[colour].src).toBe(`data:image/webp;base64,${bytes.toString("base64")}`);
    }
    const total = readdirSync(headsDir).reduce((sum, file) => sum + statSync(join(headsDir, file)).size, 0);
    expect(total).toBeLessThan(2.5 * 1024 * 1024);
  });
});

describe("resolveMascotAsset (FR-32)", () => {
  it("uses the flat set below 24 px, whatever the look", () => {
    for (let size = 12; size < 24; size += 1) expect(resolveMascotAsset(MATRIX_RABBIT_LOOK, size).kind).toBe("flat");
  });

  it("uses the plush head from 24 px only when the head shows exactly this look", () => {
    expect(resolveMascotAsset(MATRIX_RABBIT_LOOK, 24)).toMatchObject({ kind: "head", src: MASCOT_HEADS.cream.src, size: 24 });
    expect(resolveMascotAsset({ ...MATRIX_RABBIT_LOOK, accessory: "none" }, 32).kind).toBe("flat");
    expect(resolveMascotAsset({ colour: "leaf", ears: "up", eyes: "pill", accessory: "none" }, 48).kind).toBe("flat");
  });

  it("is total over 12-512 and clamps everything else", () => {
    fc.assert(fc.property(lookArb, fc.integer({ min: -100, max: 2000 }), (look: MascotLook, size) => {
      const asset = resolveMascotAsset(look, size);
      expect(asset.size).toBeGreaterThanOrEqual(12);
      expect(asset.size).toBeLessThanOrEqual(512);
      if (asset.kind === "head") expect(asset.src).toBe(MASCOT_HEADS[look.colour].src);
    }));
    expect(resolveMascotAsset(MATRIX_RABBIT_LOOK, Number.NaN).kind).toBe("flat");
  });

  it("gives every backfill seed look a plush head", () => {
    for (const look of RABBIT_SEED_LOOKS) expect(resolveMascotAsset(look, 32).kind, look.colour).toBe("head");
    expect(RABBIT_SEED_LOOKS.some((look) => look.colour === "cream" || look.accessory === "bow_tie")).toBe(false);
  });
});
