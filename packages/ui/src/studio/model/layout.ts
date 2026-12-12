import { STUDIO_PANE_SPLIT, STUDIO_RIGHT_PANEL_WIDTH, STUDIO_SIDEBAR_WIDTH } from "@matrix-os/contracts/studio";

export function clampSidebarWidth(width: number): number {
  return Math.round(Math.max(STUDIO_SIDEBAR_WIDTH.min, Math.min(STUDIO_SIDEBAR_WIDTH.max, width)));
}

export function clampRightPanelWidth(width: number): number {
  return Math.round(Math.max(STUDIO_RIGHT_PANEL_WIDTH.min, Math.min(STUDIO_RIGHT_PANEL_WIDTH.max, width)));
}

export function clampPaneSplit(value: number): number {
  return Math.max(STUDIO_PANE_SPLIT.min, Math.min(STUDIO_PANE_SPLIT.max, value));
}
