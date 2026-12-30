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

/**
 * Plush-family looks that have a plush head render (76-H), excluding the
 * rabbit's Cream + bow tie. Backfilled rabbits draw from these so they show a
 * plush head, not the flat fallback. tests/brand/mascot-assets.test.ts checks
 * each one resolves to a head.
 */
export const RABBIT_SEED_LOOKS: readonly RabbitLook[] = [
  { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" },
  { colour: "gold", ears: "up", eyes: "round_glasses", accessory: "none" },
  { colour: "coral", ears: "up", eyes: "pill", accessory: "beret" },
  { colour: "lilac", ears: "up", eyes: "pill", accessory: "scarf" },
  { colour: "plum", ears: "up", eyes: "pill", accessory: "beanie" },
  { colour: "sage", ears: "lop", eyes: "round_glasses", accessory: "none" },
  { colour: "navy", ears: "long", eyes: "sunglasses", accessory: "none" },
  { colour: "cocoa", ears: "lop", eyes: "pill", accessory: "beret" },
];

/** Deterministic look from a legacy `avatarSeed` (backfill). Cream and the bow tie stay the rabbit's signature. */
export function lookFromSeed(seed: string): RabbitLook {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return { ...RABBIT_SEED_LOOKS[hash % RABBIT_SEED_LOOKS.length]! };
}
