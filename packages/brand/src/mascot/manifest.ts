import type { MascotAccessory, MascotEars, MascotEyes, MascotLook } from "./flat-compose.js";
import { MASCOT_HEAD_DATA_URLS } from "./heads.generated.js";
import type { MascotFurColour } from "./tokens.js";

/** 3D-only head accessories (76-F "3D also: hard hat, headset, visor"); no user look selects them. */
export type MascotRenderAccessory = MascotAccessory | "hard_hat" | "headset" | "visor" | "sleep_cap";

export interface MascotHeadRender {
  colour: MascotFurColour;
  ears: MascotEars;
  eyes: MascotEyes;
  accessory: MascotRenderAccessory;
  /** Family label under the head in 76-H. */
  family: string;
  src: string;
  /** Intrinsic pixels (2x of the 48 px maximum). */
  pixels: 96;
}

const head = (colour: MascotFurColour, ears: MascotEars, eyes: MascotEyes, accessory: MascotRenderAccessory, family: string): MascotHeadRender =>
  ({ colour, ears, eyes, accessory, family, src: MASCOT_HEAD_DATA_URLS[colour], pixels: 96 });

/** One plush head per fur colour (76-H 3177:121350), with the look each render shows. */
export const MASCOT_HEADS: Record<MascotFurColour, MascotHeadRender> = {
  cream: head("cream", "up", "pill", "bow_tie", "Rabbit"),
  sky: head("sky", "up", "pill", "headphones", "Engineer"),
  gold: head("gold", "up", "round_glasses", "none", "Researcher"),
  coral: head("coral", "up", "pill", "beret", "Designer"),
  leaf: head("leaf", "up", "pill", "hard_hat", "Ops"),
  lilac: head("lilac", "up", "pill", "scarf", "Writer"),
  tangerine: head("tangerine", "up", "pill", "headset", "Support"),
  teal: head("teal", "up", "pill", "visor", "Analyst"),
  plum: head("plum", "up", "pill", "beanie", "Security"),
  sage: head("sage", "lop", "round_glasses", "none", "Hazel"),
  dusty_pink: head("dusty_pink", "lop", "wink", "bow_tie", "Rosie"),
  navy: head("navy", "long", "sunglasses", "none", "Dash"),
  mint: head("mint", "short", "sleepy", "sleep_cap", "Snooze"),
  terracotta: head("terracotta", "long", "button", "bow_tie", "Toast"),
  cocoa: head("cocoa", "lop", "pill", "beret", "Pip"),
};

export function headMatchesLook(render: MascotHeadRender, look: MascotLook): boolean {
  return render.colour === look.colour && render.ears === look.ears && render.eyes === look.eyes && render.accessory === look.accessory;
}

export const MASCOT_MIN_SIZE = 12;
export const MASCOT_MAX_SIZE = 512;

export type MascotAsset =
  | { kind: "flat"; size: number }
  | { kind: "head"; size: number; src: string; pixels: number };

/**
 * FR-32, total over every integer size 12–512 (sizes outside are clamped):
 * below 24 px the flat set; 24 px and up the plush head when its render shows
 * exactly this look (ears, eyes, accessory), otherwise the flat set. Full-body
 * 3D renders above 48 px join this table in A2's second half (hero poses).
 */
export function resolveMascotAsset(look: MascotLook, size: number): MascotAsset {
  const clamped = Math.min(MASCOT_MAX_SIZE, Math.max(MASCOT_MIN_SIZE, Math.round(Number.isFinite(size) ? size : MASCOT_MIN_SIZE)));
  if (clamped < 24) return { kind: "flat", size: clamped };
  const render = MASCOT_HEADS[look.colour];
  return headMatchesLook(render, look) ? { kind: "head", size: clamped, src: render.src, pixels: render.pixels } : { kind: "flat", size: clamped };
}
