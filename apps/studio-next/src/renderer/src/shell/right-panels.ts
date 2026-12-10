import { Folder, GitBranch, Globe, ListChecks, MousePointerClick, Search } from "lucide-react";
import type { Glyph, RightPanelDefinition } from "@/platform/feature";

/**
 * The right panel's icon strip (Figma 3b.14 `3097:51290`, referee 06:00): one fixed order across
 * every computer and tab, labels as tooltips, a count badge on Changes, a fresh panel opens on
 * Files and the last tab you picked wins after that.
 */
export interface StripPanel extends RightPanelDefinition { icon: Glyph; order: number }

/** Figma icon and order for the panels other features register by these ids. */
const DEFAULTS: Record<string, { icon: Glyph; order: number; strip?: false }> = {
  files: { icon: Folder, order: 10 },
  "source-control": { icon: GitBranch, order: 20 },
  "chat.changes": { icon: GitBranch, order: 20 },
  "verify.search": { icon: Search, order: 30 },
  preview: { icon: Globe, order: 40 },
  "agent-browser": { icon: MousePointerClick, order: 45 },
  "browser-use.agent": { icon: MousePointerClick, order: 45 },
  "verify.tests": { icon: ListChecks, order: 300 },
};

export const FIRST_PANEL = "files";

/** The strip, in order. A panel without an icon or order (and no default) stays out of it. */
export function stripPanels(panels: readonly RightPanelDefinition[]): StripPanel[] {
  const strip: StripPanel[] = [];
  for (const panel of panels) {
    const known = DEFAULTS[panel.id];
    if (panel.strip === false || known?.strip === false) continue;
    const icon = panel.icon ?? known?.icon;
    const order = panel.order ?? known?.order;
    if (!icon || order === undefined) continue;
    strip.push({ ...panel, icon, order });
  }
  // Source control's Changes, once registered, replaces the chat's read-only Changes in the strip.
  const ids = new Set(strip.map((panel) => panel.id));
  return strip
    .filter((panel) => !(panel.id === "chat.changes" && ids.has("source-control")))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

/**
 * Which panel shows for the workspace's `rightPanel` id: that panel, or the strip's first for
 * "default" and ids nobody registers (a stale saved id). Null when no panel exists at all.
 */
export function resolvePanel(panels: readonly RightPanelDefinition[], id: string | null): RightPanelDefinition | null {
  if (!id) return null;
  const exact = panels.find((panel) => panel.id === id);
  if (exact) return exact;
  const strip = stripPanels(panels);
  return strip.find((panel) => panel.id === FIRST_PANEL) ?? strip[0] ?? panels[0] ?? null;
}

// Figma: Tests & CI 3095 (400), Preview 3b.15 (480), Agent browser 84.1 (460).
const WIDTHS: Record<string, number> = { "verify.tests": 400, preview: 480, "agent-browser": 460, "browser-use.agent": 460 };
export const PANEL_WIDTH = 340;

/** The panel's width while it shows: its own, a Figma default for well-known ids, else 340. */
export function panelWidth(panel: RightPanelDefinition): number {
  const width = panel.width ?? WIDTHS[panel.id] ?? PANEL_WIDTH;
  return Math.min(Math.max(width, 280), 640);
}

/** "9+" past nine, like the Figma badge. */
export const badgeText = (count: number): string => (count > 9 ? "9+" : String(count));
