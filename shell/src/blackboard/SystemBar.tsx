"use client";

/**
 * The system button (spec 2797, protected core): always drawn by the host on
 * the blackboard, never part of a view. It opens Settings, so the owner can
 * connect an AI subscription or manage their account, and switches to Desktop
 * or Canvas, so the owner can always leave.
 */
import { useState } from "react";
import { LayoutGridIcon, MonitorIcon, Settings as SettingsIcon } from "@/lib/hugeicons";
import { Settings } from "@/components/Settings";
import { useDesktopMode } from "@/stores/desktop-mode";

const VIEWS = [
  { mode: "desktop", label: "Desktop view", Icon: MonitorIcon },
  { mode: "canvas", label: "Canvas view", Icon: LayoutGridIcon },
] as const;

export function SystemBar() {
  const setMode = useDesktopMode((state) => state.setMode);
  const [settingsOpen, setSettingsOpen] = useState(false);
  return (
    <>
      {/* Styled by `.bb-system` in ./styles, which the board loads, so the bar reads the owner's theme tokens. */}
      <nav aria-label="System" className="bb-system">
        <button type="button" className="bb-system-button" aria-label="Settings" title="Settings" onClick={() => setSettingsOpen(true)}>
          <SettingsIcon size={18} aria-hidden />
        </button>
        <span aria-hidden className="bb-system-divider" />
        {VIEWS.map(({ mode, label, Icon }) => (
          <button key={mode} type="button" className="bb-system-button" aria-label={label} title={label} onClick={() => setMode(mode)}>
            <Icon size={18} aria-hidden />
          </button>
        ))}
      </nav>
      {/* Mounted on demand: Settings is heavy and the board should not load it up front. */}
      {settingsOpen ? <Settings open onOpenChange={setSettingsOpen} defaultSection="agents-providers" /> : null}
    </>
  );
}
