"use client";

import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { DropdownMenu as Menu } from "radix-ui";
import { MoreHorizontalIcon } from "@/lib/hugeicons";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { TrafficLights } from "./TrafficLights";

export const WEB_WINDOW_HEADER_HEIGHT = 36;

const MENU_ITEM = "flex cursor-default items-center rounded-md px-2 py-1.5 text-[13px] outline-none data-[highlighted]:bg-foreground/5";

/**
 * One 36 px identity header per Web Desktop window (Figma 8.3 `3063:19227`, spec D-13), the Web
 * counterpart of Electron's StudioWindowHeader: traffic lights, app icon, title, the computer's
 * name, the app's own actions and a `…` window menu. Empty space drags; double-click zooms.
 */
export function WebWindowIdentityHeader({
  title,
  subtitle,
  icon,
  actions,
  onClose,
  onMinimize,
  onZoom,
  dragHandlers,
}: {
  title: string;
  subtitle?: string | null;
  icon?: ReactNode;
  actions?: ReactNode;
  onClose: () => void;
  onMinimize: () => void;
  onZoom: () => void;
  dragHandlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  };
}) {
  return (
    <div
      role="toolbar"
      aria-label={`${title} window`}
      data-web-window-header=""
      className="relative flex shrink-0 select-none items-center gap-2 border-b border-border bg-card pl-3 pr-2 md:cursor-grab md:active:cursor-grabbing"
      style={{ height: `${WEB_WINDOW_HEADER_HEIGHT}px` }}
      {...dragHandlers}
      onDoubleClick={(event) => {
        if (event.target instanceof Element && event.target.closest("button,[role='button'],input,a")) return;
        onZoom();
      }}
    >
      <TrafficLights onClose={onClose} onMinimize={onMinimize} onFullscreen={onZoom} />
      <span aria-hidden="true" className="w-1 shrink-0" />
      {icon ? <span aria-hidden="true" className="flex size-3.5 shrink-0 items-center justify-center overflow-hidden">{icon}</span> : null}
      <span className="min-w-0 shrink truncate text-[13px] font-medium leading-[18px] tracking-[0.13px] text-foreground">{title}</span>
      {subtitle ? <span className="min-w-0 shrink-[2] truncate text-[11px] leading-[14px] tracking-[0.11px] text-muted-foreground">{subtitle}</span> : null}
      <span aria-hidden="true" className="min-w-px flex-1" />
      {actions ? (
        <div className="flex shrink-0 items-center gap-1" onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
          {actions}
        </div>
      ) : null}
      <Menu.Root modal={false}>
        <Menu.Trigger asChild>
          <button
            type="button"
            aria-label="Window menu"
            onPointerDown={(event) => event.stopPropagation()}
            className="flex size-6 shrink-0 items-center justify-center rounded-[8px] text-muted-foreground hover:bg-foreground/5 focus-visible:outline-2 focus-visible:outline-primary"
          >
            <MoreHorizontalIcon className="size-3.5" aria-hidden="true" />
          </button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content align="end" sideOffset={6} className="min-w-40 rounded-lg border border-border bg-card p-1 shadow-lg" style={{ zIndex: SHELL_Z_INDEX.popover }}>
            <Menu.Item className={MENU_ITEM} onSelect={onMinimize}>Minimize</Menu.Item>
            <Menu.Item className={MENU_ITEM} onSelect={onZoom}>Zoom</Menu.Item>
            <Menu.Separator className="my-1 h-px bg-border" />
            <Menu.Item className={MENU_ITEM} onSelect={onClose}>Close</Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}
