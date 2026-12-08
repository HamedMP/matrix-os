import { z } from "zod/v4";

/** Mirrors `@matrix-os/brand` mascot sets (76-F); tests/contracts/rabbits/look.test.ts keeps them equal. */
export const RABBIT_FUR_COLOURS = [
  "cream", "sky", "gold", "coral", "leaf", "lilac", "tangerine", "teal",
  "plum", "sage", "dusty_pink", "navy", "mint", "terracotta", "cocoa",
] as const;
export const RABBIT_EARS = ["up", "long", "short", "lop", "one_up", "folded_tip"] as const;
export const RABBIT_EYES = ["pill", "button", "sleepy", "wink", "round_glasses", "sunglasses"] as const;
export const RABBIT_ACCESSORIES = ["none", "bow_tie", "headphones", "beret", "scarf", "beanie", "laptop"] as const;

export const RabbitLookSchema = z.object({
  colour: z.enum(RABBIT_FUR_COLOURS),
  ears: z.enum(RABBIT_EARS),
  eyes: z.enum(RABBIT_EYES),
  accessory: z.enum(RABBIT_ACCESSORIES),
}).strict();
export type RabbitLook = z.infer<typeof RabbitLookSchema>;

/** "The rabbit" (FR-40): Cream with the coral bow tie. */
export const MATRIX_RABBIT_LOOK: RabbitLook = { colour: "cream", ears: "up", eyes: "pill", accessory: "bow_tie" };

const SEED_COLOURS = RABBIT_FUR_COLOURS.filter((colour) => colour !== "cream");
const SEED_ACCESSORIES = RABBIT_ACCESSORIES.filter((accessory) => accessory !== "bow_tie");

/** Deterministic look from a legacy `avatarSeed` (backfill). Cream and the bow tie stay the rabbit's signature. */
export function lookFromSeed(seed: string): RabbitLook {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const pick = <T>(values: readonly T[], shift: number): T => values[(hash >>> shift) % values.length]!;
  return { colour: pick(SEED_COLOURS, 0), ears: pick(RABBIT_EARS, 5), eyes: pick(RABBIT_EYES, 10), accessory: pick(SEED_ACCESSORIES, 15) };
}
