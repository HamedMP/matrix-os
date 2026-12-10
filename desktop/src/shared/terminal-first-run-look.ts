import { z } from "zod/v4";
import { TerminalThemeIdSchema, TerminalThemeSchema } from "@matrix-os/contracts/terminal-themes";

export const FirstTerminalLookSchema = z.strictObject({
  themeId: TerminalThemeIdSchema,
  followAppTheme: z.boolean(),
});

export const DetectedGhosttyThemesSchema = z.array(TerminalThemeSchema.omit({ id: true }).extend({ source: z.literal("imported") })).max(200);
// The generic local state IPC has a 64 KiB value limit, including theme names.
export const MAX_FIRST_RUN_IMPORTED_THEMES = 64;
export const FirstTerminalImportedThemesSchema = z.array(TerminalThemeSchema.extend({ source: z.literal("imported") })).max(MAX_FIRST_RUN_IMPORTED_THEMES);
