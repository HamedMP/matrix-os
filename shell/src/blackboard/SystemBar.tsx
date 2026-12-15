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

const BUTTON_STYLE = { width: 36, height: 36, display: "grid", placeItems: "center", borderRadius: 10, border: 0, background: "transparent", color: "var(--mu)", cursor: "pointer" } as const;

export function SystemBar() {
  const setMode = useDesktopMode((state) => state.setMode);
  const [settingsOpen, setSettingsOpen] = useState(false);
  return (
    <>
      <nav aria-label="System" style={{ position: "fixed", top: 12, left: 12, zIndex: 20, display: "flex", gap: 4, padding: 4, borderRadius: 14, background: "var(--glass)", border: "1px solid var(--ln)" }}>
        <button type="button" aria-label="Settings" title="Settings" onClick={() => setSettingsOpen(true)} style={BUTTON_STYLE}>
          <SettingsIcon size={16} aria-hidden />
        </button>
        <span aria-hidden style={{ width: 1, margin: "8px 2px", background: "var(--ln)" }} />
        {VIEWS.map(({ mode, label, Icon }) => (
          <button key={mode} type="button" aria-label={label} title={label} onClick={() => setMode(mode)} style={BUTTON_STYLE}>
            <Icon size={16} aria-hidden />
          </button>
        ))}
      </nav>
      {/* Mounted on demand: Settings is heavy and the board should not load it up front. */}
      {settingsOpen ? <Settings open onOpenChange={setSettingsOpen} defaultSection="agents-providers" /> : null}
    </>
  );
}
