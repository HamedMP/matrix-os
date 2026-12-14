import { z } from "zod";
import { colors } from "../../ui/src/tokens.ts";

export type ColorRole = keyof typeof colors.light;
export const colorRoles = Object.keys(colors.light).filter((key): key is ColorRole => Object.hasOwn(colors.light, key));
export const ColorRole = z.enum(colorRoles);

const decimal = String.raw`[+-]?(?:\d*\.\d+|\d+)`;
const space = String.raw`[ \t\r\n\f]`;
const oklch = new RegExp(
  String.raw`^oklch\(${space}*(${decimal}%?)${space}+(${decimal}%?)${space}+(${decimal})(deg|grad|rad|turn)?(?:${space}*/${space}*(${decimal}%?))?${space}*\)$`,
  "i",
);
const hex = /^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i;

function channel(raw: string, scale = 1) {
  return raw.endsWith("%") ? (parseFloat(raw) / 100) * scale : Number(raw);
}

export function parseOklch(value: string) {
  if (value.length > 96) return;
  const match = oklch.exec(value);
  if (!match) return;
  const [, light = "", color = "", angle, unit, opacity = "1"] = match;
  const l = channel(light);
  const c = channel(color, 0.4);
  const alpha = channel(opacity);
  if (l < 0 || l > 1 || c < 0 || alpha < 0 || alpha > 1) return;
  const units = unit?.toLowerCase();
  const degrees = units === "grad" ? 0.9 : units === "rad" ? 180 / Math.PI : units === "turn" ? 360 : 1;
  return { l, c, h: (Number(angle) * degrees) % 360, alpha };
}

export const CssColor = z
  .string()
  .max(96)
  .refine(
    (value) => hex.test(value) || parseOklch(value) !== undefined,
    "Use a 3, 6 or 8 digit hex color or a numeric OKLCH color.",
  );
export type CssColor = z.infer<typeof CssColor>;

const overrides = z
  .unknown()
  .refine((value) => !value || !Object.hasOwn(value, "__proto__"), "Unknown color role.")
  .pipe(z.partialRecord(ColorRole, CssColor));

const theme = z.strictObject({
  version: z.literal(1),
  id: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and hyphens."),
  name: z.string().trim().min(1).max(40),
  light: overrides,
  dark: overrides,
  interface: z
    .strictObject({
      contrast: z.number().min(0.8).max(1.4).default(1),
      translucency: z.number().min(0).max(1).default(0),
      density: z.enum(["comfortable", "compact"]).default("comfortable"),
    })
    .optional(),
});

const maxBytes = 16 * 1024;
export function fitsThemeSize(source: string) {
  return source.length <= maxBytes && new TextEncoder().encode(source).length <= maxBytes;
}

export const ThemeDocument = z
  .unknown()
  .refine((input) => {
    try {
      const source = JSON.stringify(input);
      return source !== undefined && fitsThemeSize(source);
    } catch (error) {
      if (error instanceof TypeError) return false;
      throw error;
    }
  }, "Provide a JSON theme of at most 16 KB.")
  .pipe(theme);
export type ThemeDocument = z.infer<typeof ThemeDocument>;
