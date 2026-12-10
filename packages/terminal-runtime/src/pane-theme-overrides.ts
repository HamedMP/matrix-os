import type { TerminalTab } from "@matrix-os/contracts";
import { TerminalThemeIdSchema } from "@matrix-os/contracts/terminal-themes";
import { z } from "zod/v4";
import { terminalTabIncarnation } from "./incarnation.js";

const PaneThemeFileSchema = z.strictObject({
  version: z.literal(1),
  overrides: z.record(z.string().regex(/^ti_[a-f0-9]{32}$/), TerminalThemeIdSchema),
});

type PaneThemes = z.infer<typeof PaneThemeFileSchema>["overrides"];
type PaneThemeTab = Pick<TerminalTab, "uiState"> & { zellijTabName: string };
type PaneThemeWorkspace = { tabs: Record<string, PaneThemeTab> };

export function parsePaneThemeOverrides(value: unknown): PaneThemes {
  return value === undefined ? {} : PaneThemeFileSchema.parse(value).overrides;
}

export function serializePaneThemeOverrides(overrides: PaneThemes): string {
  return JSON.stringify({ version: 1, overrides }) + "\n";
}

export function applyPaneThemeOverrides(workspaces: PaneThemeWorkspace[], overrides: PaneThemes): void {
  if (Object.keys(overrides).length === 0) return;
  for (const workspace of workspaces) {
    for (const tab of Object.values(workspace.tabs)) {
      const themeOverrideId = overrides[terminalTabIncarnation(tab)];
      if (themeOverrideId === undefined) continue;
      tab.uiState = { placement: "active", lastSeenSeq: null, ...tab.uiState, themeOverrideId };
    }
  }
}

/** Strip theme metadata before serializing workspace files read by previous bundles. */
export function extractPaneThemeOverrides(workspaces: PaneThemeWorkspace[]): string {
  const overrides: PaneThemes = {};
  for (const workspace of workspaces) {
    for (const tab of Object.values(workspace.tabs)) {
      const uiState = tab.uiState;
      if (uiState?.themeOverrideId === undefined) continue;
      overrides[terminalTabIncarnation(tab)] = uiState.themeOverrideId;
      delete uiState.themeOverrideId;
    }
  }
  return serializePaneThemeOverrides(overrides);
}
