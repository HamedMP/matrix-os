"use client";

import { useCallback, useState } from "react";
import type { SettingsSectionId } from "@/components/Settings";

const DEFAULT_SECTION: SettingsSectionId = "agents-providers";

/** Explicit links choose a section; generic Settings openings always start at agent setup. */
export function useSettingsNavigation() {
  const [state, setState] = useState<{ open: boolean; section: SettingsSectionId; explicit: boolean; requestId: number }>({ open: false, section: DEFAULT_SECTION, explicit: false, requestId: 0 });
  // Some hosts pass this straight to onClick, so only a string names a section.
  const openSettings = useCallback((section?: SettingsSectionId) => {
    const explicit = typeof section === "string";
    setState(previous => ({ open: true, section: explicit ? section : DEFAULT_SECTION, explicit, requestId: previous.requestId + 1 }));
  }, []);
  const toggleSettings = useCallback(() => {
    setState((previous) => ({
      open: !previous.open,
      section: previous.open ? previous.section : DEFAULT_SECTION,
      explicit: previous.open ? previous.explicit : false,
      requestId: previous.open ? previous.requestId : previous.requestId + 1,
    }));
  }, []);
  const setSettingsOpen = useCallback((open: boolean) => {
    setState((previous) => ({ ...previous, open }));
  }, []);

  return {
    settingsOpen: state.open,
    settingsDefaultSection: state.section,
    settingsSectionExplicit: state.explicit,
    settingsNavigationRequestId: state.requestId,
    openSettings,
    toggleSettings,
    setSettingsOpen,
  };
}
