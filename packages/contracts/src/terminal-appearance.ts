// The account's terminal appearance (spec 2772 T1–T5, "Data model"). WS-1 owns this file.
import { z } from "zod/v4";
import { TerminalThemeIdSchema } from "@matrix-os/contracts/terminal-themes";

const FontFamilySchema = z.string().min(1).max(64).regex(/^[\x20-\x7e]+$/).refine((value) => !/[;{}<>]/.test(value), {
  message: "Font family contains a reserved character",
});

export const TerminalAppearanceSchema = z.object({
  themeSource: z.enum(["follow", "pinned"]),
  lightThemeId: TerminalThemeIdSchema,
  darkThemeId: TerminalThemeIdSchema,
  pinnedThemeId: TerminalThemeIdSchema,
  font: z.object({
    family: FontFamilySchema,
    size: z.number().int().min(9).max(32),
    lineHeight: z.number().min(1).max(2),
    ligatures: z.boolean(),
  }).strict(),
  cursor: z.object({ style: z.enum(["bar", "block", "underline"]), blink: z.boolean() }).strict(),
  padding: z.number().int().min(0).max(32),
  bell: z.enum(["off", "visual", "sound"]),
  scrollbackLines: z.number().int().min(1_000).max(50_000),
  optionAsMeta: z.boolean(),
}).strict();
export type TerminalAppearance = z.infer<typeof TerminalAppearanceSchema>;

/** Defaults from Figma 19.2 (3113:58316). */
export const DEFAULT_TERMINAL_APPEARANCE: TerminalAppearance = {
  themeSource: "follow",
  lightThemeId: "matrix-light",
  darkThemeId: "matrix-night",
  pinnedThemeId: "matrix-night",
  font: { family: "Geist Mono", size: 13, lineHeight: 1.35, ligatures: true },
  cursor: { style: "bar", blink: true },
  padding: 10,
  bell: "visual",
  scrollbackLines: 10_000,
  optionAsMeta: true,
};

export const TerminalAppearancePatchSchema = z.object({
  themeSource: TerminalAppearanceSchema.shape.themeSource.optional(),
  lightThemeId: TerminalThemeIdSchema.optional(),
  darkThemeId: TerminalThemeIdSchema.optional(),
  pinnedThemeId: TerminalThemeIdSchema.optional(),
  font: TerminalAppearanceSchema.shape.font.partial().strict().optional(),
  cursor: TerminalAppearanceSchema.shape.cursor.partial().strict().optional(),
  padding: TerminalAppearanceSchema.shape.padding.optional(),
  bell: TerminalAppearanceSchema.shape.bell.optional(),
  scrollbackLines: TerminalAppearanceSchema.shape.scrollbackLines.optional(),
  optionAsMeta: z.boolean().optional(),
}).strict();
export type TerminalAppearancePatch = z.infer<typeof TerminalAppearancePatchSchema>;

export const PatchTerminalAppearanceRequestSchema = z.object({
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  mutationId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  patch: TerminalAppearancePatchSchema,
}).strict();
export type PatchTerminalAppearanceRequest = z.infer<typeof PatchTerminalAppearanceRequestSchema>;

export const TerminalAppearanceDocumentSchema = z.object({
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  appearance: TerminalAppearanceSchema,
  updatedAt: z.string().datetime(),
}).strict();
export type TerminalAppearanceDocument = z.infer<typeof TerminalAppearanceDocumentSchema>;

/** Applies a patch; nested objects merge, everything else replaces. */
export function applyTerminalAppearancePatch(current: TerminalAppearance, patch: TerminalAppearancePatch): TerminalAppearance {
  return TerminalAppearanceSchema.parse({
    ...current,
    ...Object.fromEntries(Object.entries(patch).filter(([key, value]) => value !== undefined && key !== "font" && key !== "cursor")),
    font: { ...current.font, ...patch.font },
    cursor: { ...current.cursor, ...patch.cursor },
  });
}
