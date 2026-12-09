"use client";

import { useEffect, useState } from "react";
import type { AppearancePreferences } from "@matrix-os/ui/appearance";
import { appearanceFromWebTheme, updateWebTheme } from "@matrix-os/brand/themes/web-theme";

import { AppearanceConflictError, saveTheme, useThemeState } from "@/hooks/useTheme";

/**
 * The owner's appearance (Light, Dark or System) and one way to change it, for
 * the shared Settings section and Web Mobile's Appearance screen (M12.7).
 */
export function useAppearanceMode() {
  const { theme, loaded, loadError, writePending } = useThemeState();
  const value = appearanceFromWebTheme(theme);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [systemDark, setSystemDark] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const busy = pending || writePending || !loaded || loadError;
  async function change(patch: Partial<AppearancePreferences>) {
    if (busy) return;
    setPending(true);
    setError(null);
    try {
      await saveTheme(updateWebTheme(theme, patch, systemDark), { appearancePatch: patch });
    } catch (failure: unknown) {
      console.warn("[appearance] save failed:", failure instanceof Error ? failure.name : typeof failure);
      setError(failure instanceof AppearanceConflictError
        ? "Appearance changed elsewhere. Reload and try again."
        : "Could not save appearance. Please try again.");
    }
    setPending(false);
  }

  return {
    value,
    resolvedMode: value.mode === "system" ? (systemDark ? "dark" : "light") : value.mode,
    loaded,
    loadError,
    busy,
    error: error ?? (loadError ? "Could not load appearance. Reload before making changes." : null),
    change,
  };
}
