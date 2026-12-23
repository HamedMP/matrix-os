/**
 * Colour helpers for blackboard themes. Unlike `contrastRatio` in
 * `../customization.ts`, which answers 21 for anything that is not a hex value,
 * these composite translucent surfaces over their ground and treat colours they
 * cannot parse as failing, so a translucent or malformed surface never passes
 * a contrast check by accident.
 */
export type Rgb = readonly [number, number, number];

const HEX = /^#([0-9a-f]{6})$/i;
const RGBA = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(0|1|0?\.\d+)\s*)?\)$/i;

export interface ParsedColor {
  rgb: Rgb;
  alpha: number;
}

export function parseColor(value: string): ParsedColor | null {
  const hex = HEX.exec(value.trim());
  if (hex) {
    const n = Number.parseInt(hex[1]!, 16);
    return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: 1 };
  }
  const rgba = RGBA.exec(value.trim());
  if (!rgba) return null;
  const channels = [rgba[1], rgba[2], rgba[3]].map(Number);
  if (channels.some((channel) => channel > 255)) return null;
  return { rgb: channels as unknown as Rgb, alpha: rgba[4] === undefined ? 1 : Number(rgba[4]) };
}

/** The colour seen when `top` is drawn over an opaque `base`. */
export function composite(top: ParsedColor, base: Rgb): Rgb {
  return [0, 1, 2].map((index) => top.rgb[index]! * top.alpha + base[index]! * (1 - top.alpha)) as unknown as Rgb;
}

function channel(value: number): number {
  const v = value / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function luminance(rgb: Rgb): number {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

export function ratio(a: Rgb, b: Rgb): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

export function withAlpha(hex: string, alpha: number): string {
  const parsed = parseColor(hex);
  if (!parsed) return hex;
  return `rgba(${parsed.rgb.join(", ")}, ${alpha})`;
}

export function mixHex(a: string, b: string, amount: number): string {
  const left = parseColor(a);
  const right = parseColor(b);
  if (!left || !right) return a;
  return `#${[0, 1, 2]
    .map((index) => Math.round(left.rgb[index]! * (1 - amount) + right.rgb[index]! * amount).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;
}
