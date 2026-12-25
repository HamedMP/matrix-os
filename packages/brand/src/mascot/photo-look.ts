import { MASCOT_ACCESSORIES, type MascotAccessory, type MascotLook } from "./flat-compose.js";
import { MASCOT_HEADS } from "./manifest.js";
import { MASCOT_FUR_COLOURS, mascotFur, type MascotFurColour } from "./tokens.js";

export interface Rgb { r: number; g: number; b: number }

function toLab({ r, g, b }: Rgb): [number, number, number] {
  const linear = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
  const x = (lr * 0.4124 + lg * 0.3576 + lb * 0.1805) / 0.95047;
  const y = lr * 0.2126 + lg * 0.7152 + lb * 0.0722;
  const z = (lr * 0.0193 + lg * 0.1192 + lb * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

function hexToRgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

const FUR_LAB = MASCOT_FUR_COLOURS.map((colour) => [colour, toLab(hexToRgb(mascotFur[colour]))] as const);

/** The fur colour perceptually nearest to `rgb` (CIE76 distance in Lab). */
export function nearestMascotColour(rgb: Rgb): MascotFurColour {
  const [l, a, b] = toLab(rgb);
  let best: MascotFurColour = "cream";
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const [colour, [fl, fa, fb]] of FUR_LAB) {
    const distance = (l - fl) ** 2 + (a - fa) ** 2 + (b - fb) ** 2;
    if (distance < bestDistance) { best = colour; bestDistance = distance; }
  }
  return best;
}

/**
 * The photo's dominant colour from RGBA pixels: 4-bit buckets weighted by
 * chroma, skipping transparent pixels and near-white/near-black backgrounds
 * unless the photo is nothing else. Null for an empty or fully transparent image.
 */
export function dominantColour(pixels: ArrayLike<number>): Rgb | null {
  const buckets = new Map<number, { count: number; weight: number; r: number; g: number; b: number }>();
  const fallback = { count: 0, r: 0, g: 0, b: 0 };
  for (let index = 0; index + 3 < pixels.length; index += 4) {
    const [r, g, b, alpha] = [pixels[index]!, pixels[index + 1]!, pixels[index + 2]!, pixels[index + 3]!];
    if (alpha < 128) continue;
    fallback.count += 1; fallback.r += r; fallback.g += g; fallback.b += b;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max > 240 && min > 225) continue;
    if (max < 24) continue;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bucket = buckets.get(key) ?? { count: 0, weight: 0, r: 0, g: 0, b: 0 };
    bucket.count += 1; bucket.weight += 1 + (max - min) / 64; bucket.r += r; bucket.g += g; bucket.b += b;
    buckets.set(key, bucket);
  }
  let best: { count: number; weight: number; r: number; g: number; b: number } | undefined;
  for (const bucket of buckets.values()) if (!best || bucket.weight > best.weight) best = bucket;
  if (best) return { r: Math.round(best.r / best.count), g: Math.round(best.g / best.count), b: Math.round(best.b / best.count) };
  if (fallback.count === 0) return null;
  return { r: Math.round(fallback.r / fallback.count), g: Math.round(fallback.g / fallback.count), b: Math.round(fallback.b / fallback.count) };
}

const USER_ACCESSORIES: ReadonlySet<string> = new Set(MASCOT_ACCESSORIES);

/**
 * 83.9: a plush look for a photo. The colour is the photo's dominant colour
 * matched to the fur palette; ears, eyes and accessory follow that colour's
 * plush head so the result shows the 3D render (3D-only accessories become none).
 */
export function photoMascotLook(pixels: ArrayLike<number>): MascotLook | null {
  const colour = dominantColour(pixels);
  if (!colour) return null;
  const render = MASCOT_HEADS[nearestMascotColour(colour)];
  const accessory: MascotAccessory = USER_ACCESSORIES.has(render.accessory) ? render.accessory as MascotAccessory : "none";
  return { colour: render.colour, ears: render.ears, eyes: render.eyes, accessory };
}
