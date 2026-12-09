import { useEffect, useState } from "react";
import { useUi } from "../../stores/ui";
import { resolveSettingsSectionId, type SettingsSectionId } from "./SettingsView";
import { studioLifecycleEnabledNow } from "./studio-lifecycle-flag";

/**
 * Section state for a host that renders the Settings nav in its own sidebar and the page area in a tab (the
 * Studio view, spec 2792 LC-11; Desktop's surface frame does the same inline). Deep links
 * (`requestSettingsSection`) are consumed once while a Settings tab is open, with the same id rules as
 * SettingsView: Studio lifecycle ids pass through, legacy ids are resolved.
 */
export function useHostedSettingsSection(settingsOpen: boolean): [SettingsSectionId, (section: SettingsSectionId) => void] {
  const requested = useUi((state) => state.requestedSettingsSection);
  const [section, setSection] = useState<SettingsSectionId>("agents-providers");
  useEffect(() => {
    if (!settingsOpen || !requested) return;
    const resolved = studioLifecycleEnabledNow() ? requested as SettingsSectionId : resolveSettingsSectionId(requested);
    if (resolved) setSection(resolved);
    useUi.getState().clearRequestedSettingsSection();
  }, [requested, settingsOpen]);
  return [section, setSection];
}
