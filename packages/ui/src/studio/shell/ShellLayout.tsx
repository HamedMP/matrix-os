import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useSidebarCloseSlide } from "./use-sidebar-close-slide.js";
import { STUDIO_SIDEBAR_WIDTH } from "@matrix-os/contracts/studio";
import { clampSidebarWidth } from "../model/layout.js";
import { StudioComputerOrderContext } from "./sidebar-computer-order.js";

export interface ShellLayoutProps {
  titlebar: ReactNode;
  rail: ReactNode;
  sidebar: ReactNode;
  /** Computer IDs in the order rendered by the sidebar, also available to full-page tabs. */
  computerOrder?: readonly string[];
  /** Tab strip + tab content, or a full page (R13). */
  main: ReactNode;
  rightPanel?: ReactNode;
  statusBar: ReactNode;
  banner?: ReactNode;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  /** Committed once on pointer up, so prefs write once per drag. */
  onSidebarWidthChange?: (width: number) => void;
  /** macOS window controls drawn by Studio; given, a collapsed sidebar drops the title row (see `compact`). */
  windowControls?: ReactNode;
}

/**
 * Studio layout (R6): titlebar 36, rail 40, sidebar 260 (220–480, collapsible), main card inset 6 /
 * radius 10 with the tab strip, optional right panel, status bar 24. Transient UI overlays; nothing
 * here shifts the tab content.
 */
export function ShellLayout({ titlebar, rail, sidebar, computerOrder, main, rightPanel, statusBar, banner, sidebarWidth, sidebarCollapsed, onSidebarWidthChange, windowControls }: ShellLayoutProps) {
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  // Collapsed with window controls (macOS): no title row, the controls sit at the top of the rail (Figma).
  const compact = Boolean(sidebarCollapsed && windowControls);
  const start = useRef<{ x: number; width: number } | null>(null);
  // A non-finite width ("NaNpx") would invalidate the whole grid-template-columns and collapse the sidebar.
  const width = dragWidth ?? (Number.isFinite(sidebarWidth) ? clampSidebarWidth(sidebarWidth) : STUDIO_SIDEBAR_WIDTH.default);
  const mainRef = useRef<HTMLDivElement>(null);
  const closing = useSidebarCloseSlide(mainRef, Boolean(sidebarCollapsed), compact, width);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    start.current = { x: event.clientX, width };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    setDragWidth(clampSidebarWidth(start.current.width + event.clientX - start.current.x));
  };
  const onPointerUp = () => {
    if (start.current && dragWidth !== null) onSidebarWidthChange?.(dragWidth);
    start.current = null;
    setDragWidth(null);
  };
  const onPointerCancel = () => {
    start.current = null;
    setDragWidth(null);
  };

  return (
    <div className="st-root st-shell" data-sidebar={sidebarCollapsed ? "collapsed" : "open"} data-chrome={compact ? "compact" : undefined} data-sidebar-closing={closing ? "" : undefined} style={{ ["--st-sidebar-w" as string]: `${width}px` }}>
      {compact ? null : <div className="st-shell-title">{titlebar}</div>}
      <div className="st-shell-rail">
        {compact ? <div className="st-shell-window-controls">{windowControls}</div> : null}
        {rail}
      </div>
      <div className="st-shell-sidebar">
        {sidebar}
        {sidebarCollapsed ? null : (
          <div
            className="st-resize-handle"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            aria-valuemin={STUDIO_SIDEBAR_WIDTH.min}
            aria-valuemax={STUDIO_SIDEBAR_WIDTH.max}
            aria-valuenow={width}
            tabIndex={0}
            data-dragging={dragWidth !== null ? "true" : undefined}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onLostPointerCapture={onPointerCancel}
            onDoubleClick={() => onSidebarWidthChange?.(STUDIO_SIDEBAR_WIDTH.default)}
            onKeyDown={(event) => {
              const next = event.key === "ArrowLeft" ? width - 16 : event.key === "ArrowRight" ? width + 16
                : event.key === "Home" ? STUDIO_SIDEBAR_WIDTH.min : event.key === "End" ? STUDIO_SIDEBAR_WIDTH.max : null;
              if (next === null) return;
              event.preventDefault();
              onSidebarWidthChange?.(clampSidebarWidth(next));
            }}
          />
        )}
      </div>
      <div className="st-shell-main" ref={mainRef}>
        <div className="st-main-card">
          {banner}
          <StudioComputerOrderContext.Provider value={computerOrder}>{main}</StudioComputerOrderContext.Provider>
        </div>
        {rightPanel}
      </div>
      <div className="st-shell-status">{statusBar}</div>
    </div>
  );
}
