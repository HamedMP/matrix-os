"use client";

import type { CSSProperties, ReactNode } from "react";
import { useContext, useEffect, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ChevronDown, CircleCheck, Layers, LayoutGrid, MessageCircle, Monitor, RefreshCw, Search, SquareTerminal } from "lucide-react";
import { rabbitMarkSvg } from "@matrix-os/brand/marks";
import { CLIENT_VIEW_MODE_SHORTCUTS, type ClientViewMode } from "@matrix-os/contracts/studio";
import { formatShortcut } from "./studio/primitives/primitive-model.js";
import { StudioViewMenuContext, usePublishedStudioViewMenu } from "./studio/shell/StudioViewMenuContext.js";

const colors: CSSProperties = {
  color: "var(--text-primary, var(--foreground))",
  background: "var(--bg-surface, var(--card))",
  borderColor: "var(--border-subtle, var(--border))",
};
const actionClass = "no-drag relative flex size-7 shrink-0 items-center justify-center rounded-md outline-none transition-colors hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-current";
const rowClass = "flex w-full cursor-default items-center gap-2.5 rounded-md p-2 text-left text-[13px] outline-none hover:bg-black/5 focus-visible:bg-black/5 data-[highlighted]:bg-black/5";
const studioColors: CSSProperties = {
  color: "var(--studio-text-primary, var(--foreground))",
  background: "var(--studio-surface-raised, var(--card))",
  borderColor: "var(--studio-border-default, var(--border))",
};
const studioRowClass = "flex w-full cursor-default items-center gap-2.5 rounded-[var(--studio-radius-md)] p-2 text-left outline-none data-[highlighted]:bg-[var(--studio-sidebar-hover)] aria-checked:bg-[var(--studio-sidebar-hover)]";
const viewDetails = {
  desktop: { icon: Monitor, title: "Desktop", description: "Windows, icons and a dock" },
  canvas: { icon: LayoutGrid, title: "Canvas", description: "Free-form board of grouped windows" },
  studio: { icon: Layers, title: "Studio", description: "Projects, tabs, terminals and agents" },
} as const;
const matrixMark = rabbitMarkSvg("h-4 w-auto");

function StudioViewRow({ view }: { view: ClientViewMode }) {
  const { icon: Icon, title, description } = viewDetails[view];
  return <>
    <span className="flex size-8 shrink-0 items-center justify-center rounded-[var(--studio-radius-md)] border border-[var(--studio-border-default)] bg-[var(--studio-action-secondary)]">
      <Icon size={16} aria-hidden="true" />
    </span>
    <span className="min-w-0 flex-1">
      <span className="block text-[13px] font-medium">{title}</span>
      <span className="block text-xs text-[var(--studio-text-muted)]">{description}</span>
    </span>
    <kbd aria-hidden="true" className="shrink-0 text-[11px] text-[var(--studio-text-muted)]">{formatShortcut(CLIENT_VIEW_MODE_SHORTCUTS[view])}</kbd>
  </>;
}

type MenuOverlay = { acquire(): void; release(): void };
function useMenuOverlay(open: boolean, overlay?: MenuOverlay) {
  useEffect(() => {
    if (!open || !overlay) return;
    overlay.acquire();
    return overlay.release;
  }, [open, overlay]);
}

/** Shared structure and ordering; each renderer supplies authenticated actions. */
export function DesktopTopBarActions({ onSearch, onSupport, onTerminal, setup, agent, inbox, computer, update, account }: {
  onSearch(): void; onSupport(): void;
  /** Opens the native Terminal window. Only Electron Desktop has one, so other renderers omit it. */
  onTerminal?(): void;
  /** Getting started pill; the renderer renders nothing once setup is complete. */
  setup?: ReactNode;
  /** The Matrix agent rabbit (WS-14), until the Studio `topBar.agentSlot` lands. */
  agent?: ReactNode;
  inbox: ReactNode; computer: ReactNode; update?: ReactNode; account: ReactNode;
}) {
  return <nav aria-label="Desktop controls" className="no-drag flex h-full shrink-0 items-center gap-2" style={{ color: colors.color }}>
    {setup}
    <button type="button" aria-label="Search" title="Search (Cmd+K)" className={actionClass} onClick={onSearch}><Search size={14} aria-hidden="true" /></button>
    {onTerminal ? <button type="button" aria-label="Terminal window" title="Open Terminal window" className={actionClass} onClick={onTerminal}><SquareTerminal size={14} aria-hidden="true" /></button> : null}
    {agent}{inbox}<button type="button" aria-label="Support" title="Support chat" className={actionClass} onClick={onSupport}><MessageCircle size={14} aria-hidden="true" /></button><div className="min-w-0 w-[156px] max-[600px]:w-28">{computer}</div>{update}{account}
  </nav>;
}

export function DesktopViewMenu({ mode, onModeChange, onShowDesktop, onStudio, selected, tab = false, overlay }: {
  mode: "desktop" | "canvas"; onModeChange(mode: "desktop" | "canvas"): void; onShowDesktop(): void;
  /** Present only while Studio is available (its flags on); adds the Studio view row (Figma 8.4). */
  onStudio?: () => void;
  selected?: boolean; tab?: boolean; overlay?: MenuOverlay;
}) {
  const [open, setOpen] = useState(false);
  useMenuOverlay(open, overlay);
  const openHostStudio = useContext(StudioViewMenuContext);
  const publishedStudio = usePublishedStudioViewMenu();
  const openStudio = onStudio ?? openHostStudio ?? publishedStudio;
  const Icon = mode === "canvas" ? LayoutGrid : Monitor;
  if (openStudio) {
    return (
      <div className="no-drag flex h-full shrink-0 items-center gap-2.5 px-2.5">
        <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--studio-text-primary)]">
          <span aria-hidden="true" className="text-[var(--studio-logo-mark)]" dangerouslySetInnerHTML={{ __html: matrixMark }} />
          Matrix
        </span>
        <DropdownMenu.Root open={open} onOpenChange={setOpen}>
          <DropdownMenu.Trigger asChild>
            <button type="button" role={tab ? "tab" : undefined} aria-label={tab ? "Desktop" : "Workspace view"}
              aria-selected={tab ? selected : undefined} title="Desktop and Canvas views"
              className="flex h-[26px] shrink-0 items-center gap-1.5 rounded-[var(--studio-radius-md)] bg-[var(--studio-action-secondary)] px-2 text-xs font-medium text-[var(--studio-text-primary)] outline-none hover:bg-[var(--studio-sidebar-selected)] focus-visible:ring-2 focus-visible:ring-[var(--studio-ring)]">
              <Icon size={14} aria-hidden="true" />{viewDetails[mode].title}<ChevronDown size={12} aria-hidden="true" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content aria-labelledby={undefined} aria-label="View" side="bottom" align="start" sideOffset={6}
              className="no-drag w-[338px] rounded-[var(--studio-radius-xl)] border p-1.5 shadow-[var(--studio-shadow-float)]"
              style={{ ...studioColors, zIndex: "var(--desktop-menu-z, 11000)" }}>
              <DropdownMenu.Label className="px-2 py-1 text-[11px] text-[var(--studio-text-muted)]">View</DropdownMenu.Label>
              <DropdownMenu.RadioGroup value={mode}>
                {(["desktop", "canvas"] as const).map((view) => (
                  <DropdownMenu.RadioItem key={view} value={view} aria-label={`${viewDetails[view].title} view`} className={studioRowClass}
                    onSelect={() => { if (view === "desktop" && mode === "desktop") onShowDesktop(); else onModeChange(view); }}>
                    <StudioViewRow view={view} />
                    <span aria-hidden="true" className="w-3 shrink-0"><DropdownMenu.ItemIndicator><CircleCheck size={12} /></DropdownMenu.ItemIndicator></span>
                  </DropdownMenu.RadioItem>
                ))}
              </DropdownMenu.RadioGroup>
              <DropdownMenu.Item aria-label="Studio view" className={`${studioRowClass} pr-7`} onSelect={openStudio}>
                <StudioViewRow view="studio" />
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="my-1 h-px bg-[var(--studio-border-default)]" />
              <p className="flex items-center gap-2 px-2 py-1 text-[11px] text-[var(--studio-text-muted)]">
                <RefreshCw size={12} aria-hidden="true" />Chats, terminals and apps stay open when you switch.
              </p>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    );
  }
  return <DropdownMenu.Root open={open} onOpenChange={setOpen}>
    <DropdownMenu.Trigger asChild><button type="button" role={tab ? "tab" : undefined} aria-label={tab ? "Desktop" : "Workspace view"}
      aria-selected={tab ? selected : undefined} title="Desktop and Canvas views"
      className="no-drag flex h-[38px] w-14 shrink-0 items-center justify-center gap-1 border-r outline-none hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-current"
      style={{ borderColor: colors.borderColor, color: colors.color }}><Icon size={14} aria-hidden="true" /><ChevronDown size={12} aria-hidden="true" /></button></DropdownMenu.Trigger>
    <DropdownMenu.Portal><DropdownMenu.Content aria-label="Workspace view" side="bottom" align="start" sideOffset={6}
      className="no-drag w-[200px] rounded-xl border p-1.5 shadow-lg" style={{ ...colors, zIndex: "var(--desktop-menu-z, 11000)" }}>
      <DropdownMenu.Item className={rowClass} onSelect={onShowDesktop}><Monitor size={14} aria-hidden="true" />Show desktop</DropdownMenu.Item>
      <DropdownMenu.Separator className="my-0.5 h-px" style={{ background: colors.borderColor }} />
      <DropdownMenu.RadioGroup value={mode}>
        {(["desktop", "canvas"] as const).map(value => {
          const ModeIcon = value === "desktop" ? Monitor : LayoutGrid;
          return <DropdownMenu.RadioItem key={value} value={value} className={rowClass} onSelect={() => onModeChange(value)}>
            <ModeIcon size={14} aria-hidden="true" /><span className="flex-1">{value === "desktop" ? "Desktop view" : "Canvas view"}</span>
            <DropdownMenu.ItemIndicator><CircleCheck size={14} aria-hidden="true" /></DropdownMenu.ItemIndicator>
          </DropdownMenu.RadioItem>;
        })}
      </DropdownMenu.RadioGroup>
    </DropdownMenu.Content></DropdownMenu.Portal>
  </DropdownMenu.Root>;
}
