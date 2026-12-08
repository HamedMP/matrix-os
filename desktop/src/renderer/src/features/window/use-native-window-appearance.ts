import { useEffect } from "react";
import { invoke } from "../../lib/operator";
import { useAppearance } from "../../stores/appearance";
import { cssColorToHex } from "../../../../shared/window-appearance";

const OBSERVED = ["data-theme", "style", "data-studio-active", "data-studio-theme"];

/**
 * Themes the native window from the applied Settings → Appearance (Hamed P0 item 11): main sets
 * nativeTheme and the window background, so the frame and the area behind the hidden-inset titlebar match
 * the app. While Studio shows, the background is Studio's chrome color. Waits for Appearance to hydrate.
 */
export function useNativeWindowAppearance(): void {
  const mode = useAppearance((state) => state.resolvedMode);
  const hydrated = useAppearance((state) => state.hydrated);
  useEffect(() => {
    if (!hydrated || typeof document === "undefined") return;
    const root = document.documentElement;
    let lastSent: string | null = null;
    const send = () => {
      const style = getComputedStyle(root);
      const token = root.hasAttribute("data-studio-active") ? "--studio-surface-chrome" : "--bg-app";
      const background = cssColorToHex(style.getPropertyValue(token)) ?? (mode === "dark" ? "#0e0e13" : "#fafafa");
      const key = `${mode}:${background}`;
      if (key === lastSent) return;
      lastSent = key;
      void invoke("window:set-appearance", { mode, background }).catch((error: unknown) => {
        lastSent = null;
        console.warn("[window-appearance] update failed:", error instanceof Error ? error.name : "UnknownError");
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
