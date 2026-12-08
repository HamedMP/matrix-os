// WCAG 2.x contrast (spec 2772 T6): "N : 1 · passes" at 4.5:1, a warning under 3:1.
const PASS_RATIO = 4.5;
const WARN_RATIO = 3;

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const match = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex);
  if (!match) throw new RangeError("expected #rrggbb");
  const [r, g, b] = [match[1]!, match[2]!, match[3]!].map((part) => channel(Number.parseInt(part, 16)));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrastRatio(foreground: string, background: string): number {
  const [light, dark] = [relativeLuminance(foreground), relativeLuminance(background)].sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
}

export interface ContrastVerdict {
  ratio: number;
  passes: boolean;
  warn: boolean;
  /** "12.3 : 1 · passes" — never "passes" without a computed ratio. */
  label: string;
}

export function contrastVerdict(foreground: string, background: string): ContrastVerdict {
  const ratio = contrastRatio(foreground, background);
  const rounded = Math.floor(ratio * 10) / 10;
  const passes = ratio >= PASS_RATIO;
  return { ratio, passes, warn: ratio < WARN_RATIO, label: `${rounded.toFixed(1)} : 1 · ${passes ? "passes" : "fails"}` };
}
