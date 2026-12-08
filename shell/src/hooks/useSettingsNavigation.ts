"use client";

import { useCallback, useState } from "react";
import type { SettingsSectionId } from "@/components/Settings";

/** Only explicit Settings links carry a section. */
export function useSettingsNavigation() {
  const [state, setState] = useState<{ open: boolean; section?: SettingsSectionId; requestId: number }>({ open: false, requestId: 0 });
  const openSettings = useCallback((section?: SettingsSectionId) => {
    setState(previous => ({ open: true, section, requestId: previous.requestId + 1 }));
  }, []);
  const toggleSettings = useCallback(() => {
    setState((previous) => ({
      open: !previous.open,
      requestId: previous.open ? previous.requestId : previous.requestId + 1,
    }));
  }, []);
  const setSettingsOpen = useCallback((open: boolean) => {
    setState((previous) => ({ ...previous, open, section: open ? previous.section : undefined }));
  }, []);

  return {
    settingsOpen: state.open,
    settingsDefaultSection: state.section,
    settingsNavigationRequestId: state.requestId,
    openSettings,
    toggleSettings,
    setSettingsOpen,
  };
}
