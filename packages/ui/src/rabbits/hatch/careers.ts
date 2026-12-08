import type { RabbitLook } from "@matrix-os/contracts/rabbits";

/** Careers from the 76-F palette; each suggests the plush family look for its colour. */
export const RABBIT_CAREERS: ReadonlyArray<{ career: string; look: RabbitLook }> = [
  { career: "Engineer", look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" } },
  { career: "Researcher", look: { colour: "gold", ears: "up", eyes: "round_glasses", accessory: "none" } },
  { career: "Designer", look: { colour: "coral", ears: "up", eyes: "pill", accessory: "beret" } },
  { career: "Writer", look: { colour: "lilac", ears: "up", eyes: "pill", accessory: "scarf" } },
  { career: "Security", look: { colour: "plum", ears: "up", eyes: "pill", accessory: "beanie" } },
  { career: "Ops", look: { colour: "leaf", ears: "up", eyes: "pill", accessory: "none" } },
  { career: "Support", look: { colour: "tangerine", ears: "up", eyes: "pill", accessory: "none" } },
  { career: "Analyst", look: { colour: "teal", ears: "up", eyes: "pill", accessory: "none" } },
  { career: "Assistant", look: { colour: "sage", ears: "lop", eyes: "round_glasses", accessory: "none" } },
];

export const DEFAULT_HATCH_LOOK: RabbitLook = RABBIT_CAREERS[0]!.look;
