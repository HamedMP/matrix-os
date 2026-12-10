import type { WindowAppearance } from "../../shared/window-appearance";

interface ThemedWindow {
  isDestroyed(): boolean;
  setBackgroundColor(color: string): void;
  /** macOS only (Electron's BrowserWindow.setVibrancy). */
  setVibrancy?(type: "sidebar" | null): void;
}

export interface WindowAppearanceDeps {
  nativeTheme: { themeSource: "system" | "light" | "dark" };
  windows: () => readonly ThemedWindow[];
  /** Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
}

/** A fully transparent window background, so the vibrancy material shows behind the page. */
const TRANSPARENT = "#00000000";

/**
 * Applies the renderer's applied Appearance to the native window: `nativeTheme.themeSource` drives the
 * macOS frame, traffic-light area and system controls; the background shows behind the hidden-inset
 * titlebar and during resizes, so it takes the painted chrome color. With the translucent sidebar on (macOS
 * only) the window gets the native sidebar material and a transparent background instead.
 * Returns whether the material is on.
 */
export function applyWindowAppearance(appearance: WindowAppearance, deps: WindowAppearanceDeps): boolean {
  deps.nativeTheme.themeSource = appearance.mode;
  const mac = (deps.platform ?? process.platform) === "darwin";
  const vibrancy = mac && appearance.vibrancy === true;
  for (const win of deps.windows()) {
    if (win.isDestroyed()) continue;
    try {
      if (mac) win.setVibrancy?.(vibrancy ? "sidebar" : null);
      win.setBackgroundColor(vibrancy ? TRANSPARENT : appearance.background);
    } catch (error: unknown) {
      console.warn("[window-appearance] appearance not applied:", error instanceof Error ? error.name : "UnknownError");
    }
  }
  return vibrancy;
}
