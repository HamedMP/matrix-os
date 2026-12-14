import { parseOklch } from "@mos/contracts";

type Color = { l: number; c: number; h: number; alpha: number };

export function readColor(value: string): Color {
  const parsed = parseOklch(value);
  if (parsed) return parsed;
  const hex = value.length === 4 ? value.slice(1).replace(/./g, "$&$&") : value.slice(1);
  const component = (start: number) => parseInt(hex.slice(start, start + 2), 16) / 255;
  const linear = (n: number) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
  const r = linear(component(0));
  const g = linear(component(2));
  const b = linear(component(4));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    c: Math.hypot(x, y),
    h: (Math.atan2(y, x) * 180) / Math.PI,
    alpha: hex.length === 8 ? component(6) : 1,
  };
}

const round = (n: number) => Number(n.toFixed(6));

export function writeColor({ l, c, h, alpha }: Color) {
  const opacity = alpha === 1 ? "" : ` / ${round(alpha)}`;
  return `oklch(${round(l)} ${round(c)} ${round(h)}${opacity})`;
}

export function changeContrast(value: string, surface: number, factor: number) {
  const color = readColor(value);
  const target = surface + (color.l - surface) * factor;
  const l = Math.min(1, Math.max(0, target));
  const alpha = color.alpha < 1 ? Math.min(1, color.alpha * factor) : 1;
  return writeColor({ ...color, l: color.alpha < 1 ? color.l : l, alpha });
}
