import { FLAT_ACCESSORY_PARTS, FLAT_EARS_PARTS, FLAT_EYES_PARTS } from "./flat-parts.js";
import type { MascotFillRole, MascotFlatPart } from "./flat-types.js";
import { MASCOT_INNER_EAR_OPACITY, mascotAccent, mascotBadge, mascotFur, type MascotFurColour } from "./tokens.js";

export const MASCOT_EARS = ["up", "long", "short", "lop", "one_up", "folded_tip"] as const;
export const MASCOT_EYES = ["pill", "button", "sleepy", "wink", "round_glasses", "sunglasses"] as const;
export const MASCOT_ACCESSORIES = ["none", "bow_tie", "headphones", "beret", "scarf", "beanie", "laptop"] as const;
export const MASCOT_FLAT_STATES = ["idle", "working", "needs_you", "done", "offline"] as const;

export type MascotEars = (typeof MASCOT_EARS)[number];
export type MascotEyes = (typeof MASCOT_EYES)[number];
export type MascotAccessory = (typeof MASCOT_ACCESSORIES)[number];
export type MascotFlatState = (typeof MASCOT_FLAT_STATES)[number];

export interface MascotLook {
  colour: MascotFurColour;
  ears: MascotEars;
  eyes: MascotEyes;
  accessory: MascotAccessory;
}

export type MascotSurface = "light" | "dark";

export type FlatRabbitShape =
  | { kind: "circle"; cx: number; cy: number; r: number; fill: string; stroke?: string; strokeWidth?: number }
  | { kind: "ellipse"; cx: number; cy: number; rx: number; ry: number; fill: string }
  | { kind: "path"; d: string; fill?: string; fillOpacity?: number; stroke?: string; strokeWidth?: number };

export interface FlatRabbitComposition {
  /** 48x48 frame of Mascot/Rabbit flat; the status badge may overhang by 1px. */
  viewBox: "0 0 48 48";
  /** Forest chip behind the rabbit (Cream on light surfaces, 76-F "Don't"). */
  chip: string | null;
  /** The parts actually drawn, after state locks. */
  parts: { fur: string; ears: MascotEars | "droop"; eyes: MascotEyes | "happy"; accessory: MascotAccessory };
  shapes: FlatRabbitShape[];
}

function resolve(role: MascotFillRole, fur: string, eyesOnNavy: boolean): { colour: string; opacity?: number } {
  if (role === "fur") return { colour: fur };
  if (role === "inner") return { colour: mascotAccent.ink, opacity: MASCOT_INNER_EAR_OPACITY };
  if (role === "ink" && eyesOnNavy) return { colour: mascotFur.cream };
  return { colour: mascotAccent[role] };
}

function partShapes(part: MascotFlatPart, fur: string, eyesOnNavy = false): FlatRabbitShape[] {
  return part.map((shape) => {
    const fill = shape.fill ? resolve(shape.fill, fur, eyesOnNavy) : undefined;
    return {
      kind: "path" as const,
      d: shape.d,
      ...(fill ? { fill: fill.colour } : {}),
      ...(fill?.opacity !== undefined ? { fillOpacity: fill.opacity } : {}),
      ...(shape.stroke ? { stroke: resolve(shape.stroke, fur, false).colour, strokeWidth: shape.strokeWidth } : {}),
    };
  });
}

/**
 * Composes Mascot/Rabbit flat (76-C) from the part library. State locks:
 * offline is grey fur with droop ears and sleepy eyes; done shows happy eyes.
 * State never recolours living fur; it shows as the badge (76-F "Do").
 */
export function composeFlatRabbit(look: MascotLook, state: MascotFlatState, surface: MascotSurface = "dark"): FlatRabbitComposition {
  const offline = state === "offline";
  const fur = offline ? mascotAccent.offlineFur : mascotFur[look.colour];
  const ears = offline ? "droop" : look.ears;
  const eyes = offline ? "sleepy" : state === "done" ? "happy" : look.eyes;
  const shapes: FlatRabbitShape[] = [
    { kind: "circle", cx: 41.5, cy: 39, r: 4.5, fill: offline ? mascotAccent.offlineTail : mascotAccent.tail },
    { kind: "ellipse", cx: 24, cy: 33, rx: 18, ry: 14, fill: fur },
    ...partShapes(FLAT_EARS_PARTS[ears], fur),
    ...partShapes(FLAT_EYES_PARTS[eyes], fur, !offline && look.colour === "navy"),
    ...(look.accessory === "none" ? [] : partShapes(FLAT_ACCESSORY_PARTS[look.accessory], fur)),
  ];
  if (state === "working" || state === "needs_you" || state === "done") {
    shapes.push({ kind: "circle", cx: 40, cy: 9, r: 7.75, fill: mascotBadge[state], stroke: mascotAccent.ink, strokeWidth: 2.5 });
  }
  return {
    viewBox: "0 0 48 48",
    chip: surface === "light" && look.colour === "cream" && !offline ? mascotAccent.forest : null,
    parts: { fur, ears, eyes, accessory: look.accessory },
    shapes,
  };
}
