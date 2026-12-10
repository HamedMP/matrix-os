import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import { STUDIO_SIDEBAR_WIDTH } from "@matrix-os/contracts/studio";
import { clampSidebarWidth } from "../model/layout.js";

export interface ShellLayoutProps {
  titlebar: ReactNode;
  rail: ReactNode;
  sidebar: ReactNode;
  /** Tab strip + tab content, or a full page (R13). */
  main: ReactNode;
  rightPanel?: ReactNode;
  statusBar: ReactNode;
  banner?: ReactNode;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  /** Committed once on pointer up, so prefs write once per drag. */
  onSidebarWidthChange?: (width: number) => void;
}

/**
 * Studio layout (R6): titlebar 36, rail 40, sidebar 260 (220–480, collapsible), main card inset 6 /
 * radius 10 with the tab strip, optional right panel, status bar 24. Transient UI overlays; nothing
 * here shifts the tab content.
 */
export function ShellLayout({ titlebar, rail, sidebar, main, rightPanel, statusBar, banner, sidebarWidth, sidebarCollapsed, onSidebarWidthChange }: ShellLayoutProps) {
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const start = useRef<{ x: number; width: number } | null>(null);
  // A non-finite width ("NaNpx") would invalidate the whole grid-template-columns and collapse the sidebar.
  const width = dragWidth ?? (Number.isFinite(sidebarWidth) ? clampSidebarWidth(sidebarWidth) : STUDIO_SIDEBAR_WIDTH.default);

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
    <div className="st-root st-shell" data-sidebar={sidebarCollapsed ? "collapsed" : "open"} style={{ ["--st-sidebar-w" as string]: `${width}px` }}>
      <div className="st-shell-title">{titlebar}</div>
      <div className="st-shell-rail">{rail}</div>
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
      <div className="st-shell-main">
        <div className="st-main-card">
          {banner}
          {main}
        </div>
        {rightPanel}
      </div>
      <div className="st-shell-status">{statusBar}</div>
    </div>
  );
}
