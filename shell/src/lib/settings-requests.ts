import type { SettingsSectionId } from "@/components/Settings";

type SettingsOpener = (section: SettingsSectionId) => void;

// One opener: the mounted shell that owns the Settings panel (useSettingsNavigation).
let opener: SettingsOpener | null = null;

/** The shell that owns Settings registers how to open it; returns the unregister. */
export function bindSettingsRequests(next: SettingsOpener): () => void {
  opener = next;
  return () => {
    if (opener === next) opener = null;
  };
}

/**
 * Opens Settings at `section` from a surface that is not wired to the shell's Settings state (a
 * built-in window such as the Matrix Store). False when no shell owns Settings right now.
 */
export function requestSettings(section: SettingsSectionId): boolean {
  if (!opener) return false;
  opener(section);
  return true;
}
