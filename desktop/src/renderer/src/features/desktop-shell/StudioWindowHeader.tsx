import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { MoreHorizontal, PanelLeft } from "@renderer/lib/hugeicons";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { TrafficLights, useOSWindowSidebar } from "./OSWindow";

export const STUDIO_WINDOW_HEADER_HEIGHT = 36;

/** The header inside an OSWindow: its panel toggle drives the window's own sidebar, when it has one. */
export function OSWindowStudioHeader(props: Omit<Parameters<typeof StudioWindowHeader>[0], "panel"> & { panelLabel?: string }) {
  const { panelLabel = "Toggle sidebar", ...rest } = props;
  const sidebar = useOSWindowSidebar();
  const panel = sidebar?.available
    ? { shown: sidebar.sidebarShown, onToggle: () => sidebar.setSidebarShown(!sidebar.sidebarShown), label: panelLabel }
    : undefined;
  return <StudioWindowHeader {...rest} panel={panel} />;
}

const ICON_BUTTON = "no-drag flex size-6 shrink-0 items-center justify-center rounded-[8px] text-[var(--studio-text-muted,var(--text-secondary))] transition-colors hover:bg-[var(--studio-surface-hover,var(--bg-hover))] focus-visible:outline-2 focus-visible:outline-[var(--studio-ring,var(--accent))] aria-pressed:text-[var(--studio-text-primary,var(--text-primary))]";
const MENU_ITEM = "flex cursor-default items-center rounded-md px-2 py-1.5 text-[13px] outline-none data-[highlighted]:bg-[var(--studio-surface-hover,var(--bg-hover))]";

/**
 * One 36 px identity header per Desktop window (Figma 8.3 `3063:19227`, spec D-13): traffic
 * lights, app icon, title, a computer/context subtitle, the app's own actions, an optional
 * panel toggle and a `…` window menu. Empty header space drags the window; double-click zooms.
 */
export default function StudioWindowHeader({
  title,
  subtitle,
  icon,
  actions,
  panel,
  onClose,
  onMinimize,
  onMaximize,
  onDragStart,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  actions?: ReactNode;
  panel?: { shown: boolean; onToggle: () => void; label: string };
  onClose: () => void;
  onMinimize: () => void;
  onMaximize: () => void;
  onDragStart?: (event: ReactPointerEvent<HTMLDivElement>) => void;
}) {
  return (
    <div
      role="toolbar"
      aria-label={`${title} window`}
      data-studio-window-header=""
      className="relative flex shrink-0 items-center gap-2 pl-3 pr-2"
      style={{
        height: `${STUDIO_WINDOW_HEADER_HEIGHT}px`,
        background: "var(--studio-surface-base, var(--bg-surface))",
        borderBottom: "1px solid var(--studio-border-default, var(--border-default))",
      }}
    >
      <div
        data-testid="studio-window-header-drag"
        aria-hidden="true"
        className="absolute inset-0"
        onPointerDown={onDragStart}
        onDoubleClick={onMaximize}
      />
      <div className="relative flex shrink-0 items-center">
        <TrafficLights onClose={onClose} onMinimize={onMinimize} onMaximize={onMaximize} />
      </div>
      <span aria-hidden="true" className="w-1 shrink-0" />
      {icon ? <span aria-hidden="true" className="pointer-events-none relative flex size-3.5 shrink-0 items-center justify-center overflow-hidden">{icon}</span> : null}
      <span
        className="pointer-events-none relative min-w-0 shrink truncate"
        style={{ fontSize: "13px", lineHeight: "18px", fontWeight: 500, letterSpacing: "0.13px", color: "var(--studio-text-primary, var(--text-primary))" }}
      >
        {title}
      </span>
      {subtitle ? (
        <span
          className="pointer-events-none relative min-w-0 shrink-[2] truncate"
          style={{ fontSize: "11px", lineHeight: "14px", letterSpacing: "0.11px", color: "var(--studio-text-faint, var(--text-tertiary))" }}
        >
          {subtitle}
        </span>
      ) : null}
      <span aria-hidden="true" className="pointer-events-none min-w-px flex-1" />
      {actions ? <div className="no-drag relative flex shrink-0 items-center gap-1">{actions}</div> : null}
      {panel ? (
        <button
          type="button"
          aria-label={panel.label}
          aria-pressed={panel.shown}
          className={`${ICON_BUTTON} relative`}
          onClick={panel.onToggle}
        >
          <PanelLeft size={14} aria-hidden="true" />
        </button>
      ) : null}
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild>
          <button type="button" aria-label="Window menu" className={`${ICON_BUTTON} relative`}>
            <MoreHorizontal size={14} aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={6}
            className="min-w-40 rounded-lg border p-1"
            style={{
              zIndex: DESKTOP_Z_INDEX.popover,
              background: "var(--studio-surface-raised, var(--bg-raised))",
              borderColor: "var(--studio-border-default, var(--border-default))",
              color: "var(--studio-text-primary, var(--text-primary))",
              boxShadow: "var(--studio-shadow-float, var(--shadow-2))",
            }}
          >
            <DropdownMenu.Item className={MENU_ITEM} onSelect={onMinimize}>Minimize</DropdownMenu.Item>
            <DropdownMenu.Item className={MENU_ITEM} onSelect={onMaximize}>Zoom</DropdownMenu.Item>
            <DropdownMenu.Separator className="my-1 h-px" style={{ background: "var(--studio-border-default, var(--border-default))" }} />
            <DropdownMenu.Item className={MENU_ITEM} onSelect={onClose}>Close</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}
