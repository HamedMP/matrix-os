import type { ReactNode } from "react";
import { ChevronLeft, PanelLeft } from "lucide-react";
import { IconButton } from "../primitives/IconButton.js";

export interface TitlebarProps {
  /** "native": macOS draws traffic lights, leave room; "none": Web. */
  trafficLights?: "native" | "none";
  signedIn: boolean;
  /** `topBar.agentSlot`: WS-14 mounts the Matrix rabbit button here (R30). */
  agentSlot?: ReactNode;
  /** Extra controls before the sidebar toggle (voice, etc.). */
  actions?: ReactNode;
  onToggleSidebar?: () => void;
  sidebarCollapsed?: boolean;
  onBack?: () => void;
}

function MatrixMark() {
  return (
    <svg className="st-titlebar-mark" viewBox="0 0 16 16" aria-hidden fill="currentColor">
      <path d="M2 13V3h2.2L8 8.4 11.8 3H14v10h-2V6.6L8.6 11.4h-1.2L4 6.6V13z" />
    </svg>
  );
}

/** Figma Titlebar `3031:69` and signed-out Titlebar `3107:57202`. */
export function Titlebar({ trafficLights = "none", signedIn, agentSlot, actions, onToggleSidebar, sidebarCollapsed, onBack }: TitlebarProps) {
  return (
    <header className="st-titlebar" data-traffic-lights={trafficLights}>
      <MatrixMark />
      <span className="st-titlebar-title">Matrix</span>
      <span className="st-titlebar-spacer" />
      {signedIn ? agentSlot : <span className="st-titlebar-signed-out">Not signed in</span>}
      {actions}
      {onToggleSidebar ? <IconButton icon={PanelLeft} label={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"} onClick={onToggleSidebar} active={!sidebarCollapsed} /> : null}
      {onBack ? <IconButton icon={ChevronLeft} label="Back" onClick={onBack} /> : null}
    </header>
  );
}
