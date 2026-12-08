/**
 * Client-side OS view modes (spec 2781 §5). The server `OS_VIEW_MODES` stays
 * `["desktop","canvas"]` until WS-2's view registry replaces both, so a
 * downgraded host never reads `studio`.
 */
export const CLIENT_VIEW_MODES = ["desktop", "canvas", "studio"] as const;
export type ClientViewMode = (typeof CLIENT_VIEW_MODES)[number];

export const CLIENT_VIEW_MODE_LABELS: Record<ClientViewMode, string> = {
  desktop: "Desktop",
  canvas: "Canvas",
  studio: "Studio",
};

/** ⌃⌘1–3 switch directly (R14). */
export const CLIENT_VIEW_MODE_SHORTCUTS: Record<ClientViewMode, string> = {
  desktop: "Ctrl+Meta+1",
  canvas: "Ctrl+Meta+2",
  studio: "Ctrl+Meta+3",
};

export function isClientViewMode(value: unknown): value is ClientViewMode {
  return typeof value === "string" && (CLIENT_VIEW_MODES as readonly string[]).includes(value);
}

/** Unknown or missing values open Desktop, the default presentation. */
export function normalizeClientViewMode(value: unknown): ClientViewMode {
  return isClientViewMode(value) ? value : "desktop";
}
