// Studio Settings page chrome: left settings nav and the breadcrumb header.
// Recipes from Orca's settings view (MIT, Copyright (c) 2026 Lovecast Inc.):
// "Back to app" row, search field, uppercase group labels, 32px nav items,
// 48px breadcrumb header. See THIRD_PARTY_NOTICES.md. Matrix's own sections
// render unchanged inside; Desktop's Settings is not affected.
import { useMemo, useState } from "react";
import { ArrowLeft, Search, X } from "lucide-react";
import { SETTINGS_SECTIONS, type SettingsSectionId } from "../settings/SettingsView";
import { useInstalledApps } from "../installed-apps/installed-apps";
import { groupSettingsSections, ICON_STROKE } from "./studio-model";
import { KeyCaps } from "./studio-parts";

export function StudioSettingsNav({ section, onSectionChange, onBack }: {
  section: SettingsSectionId;
  onSectionChange: (section: SettingsSectionId) => void;
  onBack: () => void;
}) {
  const [query, setQuery] = useState("");
  const installsAvailable = useInstalledApps()?.available === true;
  const groups = useMemo(
    () => groupSettingsSections(SETTINGS_SECTIONS, query, installsAvailable ? [] : ["installed-apps"]),
    [query, installsAvailable],
  );
  return (
    <aside className="studio-sidebar studio-settings-nav" aria-label="Settings sections">
      <div className="studio-settings-back">
        <button type="button" onClick={onBack}>
          <ArrowLeft size={16} strokeWidth={ICON_STROKE} />
          <span>Back to app</span>
        </button>
      </div>
      <div className="studio-settings-search">
        <Search size={16} strokeWidth={ICON_STROKE} aria-hidden />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search settings" aria-label="Search settings" data-no-focus-ring />
        <KeyCaps keys={["⌘", "F"]} />
      </div>
      <div className="studio-settings-groups">
        {groups.map(({ group, items }) => (
          <div key={group} className="studio-settings-group">
            <p className="studio-settings-group-label">{group}</p>
            <div className="studio-settings-items">
              {items.map((item) => (
                <button key={item.id} type="button" className="studio-settings-item" aria-current={item.id === section ? "page" : undefined}
                  onClick={() => onSectionChange(item.id)}>
                  <span className="studio-settings-item-icon">{item.icon}</span>
                  <span className="truncate">{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
        {groups.length === 0 ? <p className="studio-settings-empty">No settings match “{query.trim()}”.</p> : null}
      </div>
    </aside>
  );
}

export function StudioSettingsHeader({ section, onClose }: { section: SettingsSectionId; onClose: () => void }) {
  const label = SETTINGS_SECTIONS.find((s) => s.id === section)?.label ?? "Settings";
  return (
    <header className="studio-settings-header">
      <nav aria-label="Breadcrumb" className="studio-settings-crumbs">
        <span>Settings</span><span aria-hidden>/</span><span className="studio-settings-crumb-current">{label}</span>
      </nav>
      <button type="button" className="studio-settings-close" aria-label="Close settings" title="Close settings" onClick={onClose}>
        <X size={16} strokeWidth={ICON_STROKE} />
      </button>
    </header>
  );
}
