import { z } from "zod/v4";
import { COLOR_FIELDS, FONT_OPTIONS, MONO_FONT_OPTIONS } from "@matrix-os/brand/themes";
import { HexColorSchema, ThemeIdSchema } from "@matrix-os/contracts/theme-file";

const customColors = z.partialRecord(z.enum(COLOR_FIELDS), HexColorSchema);
const AppearancePatchSchema = z.strictObject({
  themeId: ThemeIdSchema.optional(),
  mode: z.enum(["light", "dark", "system"]).optional(),
  accent: HexColorSchema.nullable().optional(),
  fontId: z.enum(FONT_OPTIONS.map(({ id }) => id)).optional(),
  monoFontId: z.enum(MONO_FONT_OPTIONS.map(({ id }) => id)).optional(),
  customTheme: z.strictObject({ baseThemeId: ThemeIdSchema, light: customColors, dark: customColors }).nullable().optional(),
});

export const LegacyAppearancePatchSchema = z.strictObject({
  baseRevision: z.number().int().min(0),
  appearance: AppearancePatchSchema,
});

const keys = Object.keys(AppearancePatchSchema.shape);
type FieldRevisions = Record<string, number>;

export function appearanceFieldRevision(current: FieldRevisions | undefined, field: string, revision: number): number {
  const value = current?.[field];
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= revision ? value : revision;
}

/** Older documents establish their field revision baseline at their current revision. */
export function updateAppearanceFieldRevisions(
  current: FieldRevisions | undefined,
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
  revision: number,
  changedFonts: readonly string[] = [],
): FieldRevisions {
  return Object.fromEntries(keys.map((key) => {
    const changed = changedFonts.includes(key) || JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]);
    return [key, changed ? revision + 1 : appearanceFieldRevision(current, key, revision)];
  }));
}
