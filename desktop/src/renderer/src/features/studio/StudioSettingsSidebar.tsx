import { ArrowLeft } from "lucide-react";
import { SettingsSidebar, type SettingsSectionId } from "../settings/SettingsView";

/**
 * Settings in Studio's sidebar slot (Figma 3g.1 `3048:9886`): a "Back to app" row above the shared Settings nav,
 * which fills the column (no inner card).
 */
export function StudioSettingsSidebar({ section, onSectionChange, onBack }: {
  section: SettingsSectionId;
  onSectionChange: (section: SettingsSectionId) => void;
  onBack: () => void;
}) {
  return (
    <div className="st-settings-sidebar">
      <button type="button" className="st-settings-back" onClick={onBack}>
        <ArrowLeft aria-hidden strokeWidth={1.75} />
        Back to app
      </button>
      <SettingsSidebar section={section} onSectionChange={onSectionChange} />
    </div>
  );
}
