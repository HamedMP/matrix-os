"use client";

import { useCallback, useState } from "react";
import type { SettingsSectionId } from "@/components/Settings";

const DEFAULT_SECTION: SettingsSectionId = "agents-providers";

type NavigationState = { open: boolean; section: SettingsSectionId; requestId: number; explicit: boolean };

/**
 * Explicit links choose a section; generic Settings openings always start at agent setup. `explicit` tells Settings a
 * caller named the page (even the default one), so an inactive plan only redirects generic openings to Billing.
 */
export function useSettingsNavigation() {
  const [state, setState] = useState<NavigationState>({ open: false, section: DEFAULT_SECTION, requestId: 0, explicit: false });
  const openSettings = useCallback((section?: SettingsSectionId) => {
    // Handlers sometimes pass a click event here; only a named section counts as explicit.
    const named = typeof section === "string";
    setState(previous => ({ open: true, section: named ? section : DEFAULT_SECTION, requestId: previous.requestId + 1, explicit: named }));
  }, []);
  const toggleSettings = useCallback(() => {
    setState((previous) => ({
      open: !previous.open,
      section: previous.open ? previous.section : DEFAULT_SECTION,
      requestId: previous.open ? previous.requestId : previous.requestId + 1,
      explicit: previous.open ? previous.explicit : false,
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
