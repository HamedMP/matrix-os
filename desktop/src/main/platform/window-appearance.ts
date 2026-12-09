import type { WindowAppearance } from "../../shared/window-appearance";

interface ThemedWindow {
  isDestroyed(): boolean;
  setBackgroundColor(color: string): void;
}

export interface WindowAppearanceDeps {
  nativeTheme: { themeSource: "system" | "light" | "dark" };
  windows: () => readonly ThemedWindow[];
}

/**
 * Applies the renderer's applied Appearance to the native window: `nativeTheme.themeSource` drives the
 * macOS frame, traffic-light area and system controls; the background shows behind the hidden-inset
 * titlebar and during resizes, so it takes the painted chrome color.
 */
export function applyWindowAppearance(appearance: WindowAppearance, deps: WindowAppearanceDeps): void {
  deps.nativeTheme.themeSource = appearance.mode;
  for (const win of deps.windows()) {
    if (win.isDestroyed()) continue;
    try {
      win.setBackgroundColor(appearance.background);
    } catch (error: unknown) {
      console.warn("[window-appearance] background not applied:", error instanceof Error ? error.name : "UnknownError");
    }
  }
}
