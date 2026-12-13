import type { ReactNode } from "react";
import { useLibrary } from "./LibraryContext.js";
import { ChevronRight, ChevronLeft, PanelLeft } from "lucide-react";
import { rabbitMarkSvg } from "@matrix-os/brand/marks";
import { IconButton } from "../primitives/IconButton.js";

export interface TitlebarProps {
  /** "native": macOS draws traffic lights, leave room; "none": Web. */
  trafficLights?: "native" | "none";
  signedIn: boolean;
  /** Replaces the static Matrix mark and title; signed-in Studio passes `StudioViewMenu` (Figma 21.6). */
  brand?: ReactNode;
  /** `topBar.agentSlot`: WS-14 mounts the Matrix rabbit button here (R30). */
  agentSlot?: ReactNode;
  /** Extra controls before the sidebar toggle (voice, etc.). */
  actions?: ReactNode;
  onToggleSidebar?: () => void;
  sidebarCollapsed?: boolean;
  onBack?: () => void;
}

const RABBIT_MARK = rabbitMarkSvg("st-titlebar-mark");

/** The Matrix rabbit mark from `@matrix-os/brand` (Figma Titlebar `3031:69`). */
export function MatrixMark() {
  return <span className="st-titlebar-mark-slot" aria-hidden dangerouslySetInnerHTML={{ __html: RABBIT_MARK }} />;
}

/** Figma Titlebar `3031:69` and signed-out Titlebar `3107:57202`. */
export function Titlebar({ trafficLights = "none", signedIn, brand, agentSlot, actions, onToggleSidebar, sidebarCollapsed, onBack }: TitlebarProps) {
  const library=useLibrary();
  return (
    <header className="st-titlebar" data-library={library ? "" : undefined} data-studio-nav="" data-traffic-lights={trafficLights}>
      {brand ?? <><MatrixMark /><span className="st-titlebar-title">Matrix</span></>}
      <span className="st-titlebar-spacer" />
      {signedIn ? agentSlot : <span className="st-titlebar-signed-out">Not signed in</span>}
      {actions}
      {!onBack && library && !library.disabled && <>
        <IconButton icon={ChevronLeft} label="Go back" disabled={!library.backward&&!library.page} onClick={()=>library.history(-1)}/>
        <IconButton icon={ChevronRight} label="Go forward" disabled={!library.forward} onClick={()=>library.history(1)}/>
      </>}
      {onToggleSidebar ? <IconButton icon={PanelLeft} label={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"} onClick={onToggleSidebar} active={!sidebarCollapsed} /> : null}
      {onBack ? <IconButton icon={ChevronLeft} label="Back" onClick={onBack} /> : null}
    </header>
  );
}
