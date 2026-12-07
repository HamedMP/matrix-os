// Studio status bar: 24px strip on the shell frame. Layout and segment recipe
// from Orca's StatusBarSurface (MIT, Copyright (c) 2026 Lovecast Inc.); see
// THIRD_PARTY_NOTICES.md. Data is Matrix's: computer, terminals, attention.
import { Command, Server, SquareTerminal } from "lucide-react";
import { useConnection } from "../../stores/connection";
import { useShellSessions } from "../../stores/shell-sessions";
import { useTabs } from "../../stores/tabs";
import { useUi } from "../../stores/ui";
import { countStatuses } from "./studio-model";
import { ICON_STROKE, StatusGlyph } from "./studio-parts";

export function StudioStatusBar() {
  const api = useConnection((s) => s.api);
  const handle = useConnection((s) => s.handle);
  const sessions = useShellSessions((s) => s.sessions);
  const { total, working, waiting } = countStatuses(sessions);
  return (
    <footer className="studio-statusbar">
      <div className="studio-status-group">
        <span className="studio-status-segment" title={api ? "Connected" : "Disconnected"}>
          <Server size={14} strokeWidth={ICON_STROKE} />
          <span>{handle ?? "Matrix computer"}</span>
          <span className="studio-status-dot" data-online={api ? "true" : "false"} aria-label={api ? "Connected" : "Disconnected"} />
        </span>
      </div>
      <div className="studio-status-spacer" />
      <div className="studio-status-group">
        {working > 0 ? <span className="studio-status-segment"><StatusGlyph status="running" />{working} working</span> : null}
        {waiting > 0 ? <span className="studio-status-segment"><StatusGlyph status="waiting" />{waiting} need you</span> : null}
        <button type="button" className="studio-status-segment" title="Terminals" onClick={() => useTabs.getState().openTab({ kind: "terminals", title: "Terminals" })}>
          <SquareTerminal size={14} strokeWidth={ICON_STROKE} />
          <span className="tabular-nums">{total}</span>
        </button>
        <button type="button" className="studio-status-segment" title="Command palette (⌘K)" onClick={() => useUi.getState().setPaletteOpen(true)}>
          <Command size={14} strokeWidth={ICON_STROKE} />
          <span>K</span>
        </button>
      </div>
    </footer>
  );
}
