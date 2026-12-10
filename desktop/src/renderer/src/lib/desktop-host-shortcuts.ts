import { useMemo } from "react";
import type { HostShortcut } from "@matrix-os/ui/studio";
import { useShortcuts } from "../stores/shortcuts";

/**
 * Keys Electron binds outside Studio's registry, for the 3b.12 shortcut sheet: Settings from the app's own shortcut
 * catalog (nav.settings, ⌘, by default), shown with the user's current binding and only while one is bound.
 */
export function useDesktopHostShortcuts(): readonly HostShortcut[] {
  const settings = useShortcuts((state) => state.snapshot?.effective["nav.settings"]?.[0] ?? null);
  // The catalog writes macOS Command as "Cmd"; the sheet's key chips read "Meta" (⌘).
  return useMemo(() => (settings
    ? [{ id: "nav.settings", title: "Settings", group: "General", shortcut: settings.replace(/\bCmd\b/g, "Meta"), after: "studio.palette" }]
    : []), [settings]);
}
