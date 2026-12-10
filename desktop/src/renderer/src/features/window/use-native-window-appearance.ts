import { useEffect } from "react";
import { getThemeVariant } from "@matrix-os/brand/themes";
import { STUDIO_TOKENS } from "@matrix-os/brand/studio";
import { invoke } from "../../lib/operator";
import { desktopPlatform } from "../../lib/desktop-platform";
import { syncsNativeTitlebarOverlay } from "../../lib/titlebar-chrome";
import { useAppearance } from "../../stores/appearance";
import { cssColorToHex } from "../../../../shared/window-appearance";

const OBSERVED = ["data-theme", "style", "data-studio-active", "data-studio-theme"];

/**
 * Themes the native window from the applied Settings → Appearance (Hamed P0 item 11): main sets
 * nativeTheme and the window background, so the frame and the area behind the hidden-inset titlebar match
 * the app. While Studio shows, the background is Studio's chrome color. On the Windows main window it also
 * owns the caption-button overlay, which follows the same switch. Waits for Appearance to hydrate.
 */
export function useNativeWindowAppearance(): void {
  const mode = useAppearance((state) => state.resolvedMode);
  const hydrated = useAppearance((state) => state.hydrated);
  useEffect(() => {
    if (!hydrated || typeof document === "undefined") return;
    const root = document.documentElement;
    const overlay = syncsNativeTitlebarOverlay(desktopPlatform(), window.location.search);
    let lastSent: string | null = null;
    let lastOverlay: string | null = null;
    const send = () => {
      const style = getComputedStyle(root);
      const studio = root.hasAttribute("data-studio-active");
      const read = (token: string, fallback: string) => cssColorToHex(style.getPropertyValue(token)) ?? fallback;
      const matrix = getThemeVariant("matrix", mode).chrome;
      const background = studio
        ? read("--studio-surface-chrome", STUDIO_TOKENS[mode]["surface-chrome"])
        : read("--bg-app", matrix.background);
      const key = `${mode}:${background}`;
      if (key !== lastSent) {
        lastSent = key;
        void invoke("window:set-appearance", { mode, background }).catch((error: unknown) => {
          lastSent = null;
          console.warn("[window-appearance] update failed:", error instanceof Error ? error.name : "UnknownError");
        });
      }
      if (!overlay) return;
      const colors = studio
        ? { color: background, symbolColor: read("--studio-text-primary", STUDIO_TOKENS[mode]["text-primary"]) }
        : { color: read("--bg-sunken", matrix.surface0), symbolColor: read("--text-primary", matrix.foreground) };
      const overlayKey = `${colors.color}:${colors.symbolColor}`;
      if (overlayKey === lastOverlay) return;
      lastOverlay = overlayKey;
      void invoke("window:set-titlebar-overlay", colors).catch((error: unknown) => {
        lastOverlay = null;
        console.warn("[window-appearance] titlebar overlay failed:", error instanceof Error ? error.name : "UnknownError");
      });
    };
    send();
    const observer = new MutationObserver(send);
    observer.observe(root, { attributes: true, attributeFilter: OBSERVED });
    return () => observer.disconnect();
  }, [hydrated, mode]);
}

/** Mounted once in the main window's App. */
export function NativeWindowAppearance(): null {
  useNativeWindowAppearance();
  return null;
}
