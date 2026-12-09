import { Ellipsis, Monitor, Moon, PanelRight, Plus, Sun, X } from "lucide-react";
import { memo, useRef, useState } from "react";
import type { Tab } from "@/platform/feature";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { useAppearance } from "@/platform/theme";
import { useClient } from "@/platform/client";
import { IS_MAC, formatKeys } from "@/platform/keys";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { ComputerMark, GlyphIcon, Icon, IconButton, MenuItem, MenuLabel, MenuSeparator, Popover, StatusGlyph } from "@matrix-os/studio-ui";
import { closeTabWithConfirm } from "./commands";
import { NewTabPicker } from "./NewTabPicker";

/** Studio/Tab bar (3097:51101) with section 89 computer marks: tabs from any computer, new tab, right panel, more. */
export function TabBar() {
  const tabs = useWorkspace((state) => state.tabs);
  const activeTabId = useWorkspace((state) => state.activeTabId);
  const rightPanel = useWorkspace((state) => state.rightPanel);
  const toggleRightPanel = useWorkspace((state) => state.toggleRightPanel);
  const { computers } = useComputers();
  const showMarks = new Set(tabs.map((tab) => tab.computer).filter(Boolean)).size > 1 || computers.length > 1;
  const plus = useRef<HTMLButtonElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  return (
    <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border-default bg-surface-base px-1.5">
      <div role="tablist" aria-label="Open tabs" className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
        {tabs.map((tab) => (
          <TabButton key={tab.id} tab={tab} active={tab.id === activeTabId} showMark={showMarks} />
        ))}
      </div>
      <IconButton ref={plus} icon={Plus} label="New tab" aria-haspopup="dialog" aria-expanded={pickerOpen} onClick={() => setPickerOpen((open) => !open)} />
      <NewTabPicker anchor={plus} open={pickerOpen} onClose={() => setPickerOpen(false)} />
      <div className="app-drag h-full min-w-6 flex-1" />
      <IconButton icon={PanelRight} label={rightPanel ? "Hide right panel" : "Show right panel"} active={Boolean(rightPanel)} onClick={() => toggleRightPanel()} />
      <MoreMenu />
    </div>
  );
}

/** Memoized: a status change on one tab re-renders that tab only. */
const TabButton = memo(function TabButton({ tab, active, showMark }: { tab: Tab; active: boolean; showMark: boolean }) {
  const activate = useWorkspace((state) => state.activateTab);
  const { computers } = useComputers();
  const computer = computers.find((candidate) => candidate.slot === tab.computer);
  const surface = registry.surfaces.get(tab.kind);
  return (
    <div
      role="tab"
      tabIndex={active ? 0 : -1}
      aria-selected={active}
      title={computer ? `${tab.title} · ${computer.label}` : tab.title}
      onClick={() => activate(tab.id)}
      onAuxClick={(event) => { if (event.button === 1) void closeTabWithConfirm(tab.id); }}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") activate(tab.id); }}
      className={`group relative flex h-7 max-w-[240px] shrink-0 items-center gap-1.5 rounded-md pr-1.5 pl-2 transition-colors duration-100 ${active ? "bg-sidebar-hover" : "hover:bg-surface-hover"}`}
    >
      {showMark && computer ? <ComputerMark identity={computer.identity} /> : null}
      {surface ? <GlyphIcon glyph={surface.icon} size={14} className="shrink-0 text-text-muted" /> : null}
      <span className={`type-small min-w-0 truncate ${active ? "text-text-primary" : "text-text-muted"}`}>{tab.title}</span>
      {tab.status && tab.status !== "idle" ? <StatusGlyph status={tab.status} /> : null}
      {/* Active tab: close sits inline. Inactive: it overlays the tab's end on hover, so nothing shifts. */}
      <button
        type="button"
        aria-label={`Close ${tab.title}`}
        tabIndex={-1}
        onClick={(event) => { event.stopPropagation(); void closeTabWithConfirm(tab.id); }}
        className={`size-4 shrink-0 items-center justify-center rounded-[4px] text-text-muted hover:text-text-primary ${active ? "flex hover:bg-sidebar-selected" : "absolute right-1.5 hidden bg-surface-hover group-hover:flex"}`}
      >
        <Icon icon={X} size={12} />
      </button>
      {active && computer && showMark ? (
        <span aria-hidden className="absolute right-2 bottom-0 left-2 h-0.5 rounded-[1px]" style={{ background: `var(--computer-${computer.identity.color})` }} />
      ) : null}
    </div>
  );
});

function MoreMenu() {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const client = useClient();
  const preference = useAppearance((state) => state.preference);
  const setPreference = useAppearance((state) => state.setPreference);
  const choose = (value: "light" | "dark" | "system") => { void setPreference(client, value); setOpen(false); };
  return (
    <>
      <IconButton ref={anchor} icon={Ellipsis} label="More actions" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((value) => !value)} />
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label="More" align="end" width={220}>
        <MenuLabel>Appearance</MenuLabel>
        <MenuItem selected={preference === "light"} onSelect={() => choose("light")} lead={<Icon icon={Sun} size={14} className="text-text-muted" />}>Light</MenuItem>
        <MenuItem selected={preference === "dark"} onSelect={() => choose("dark")} lead={<Icon icon={Moon} size={14} className="text-text-muted" />}>Dark</MenuItem>
        <MenuItem selected={preference === "system"} onSelect={() => choose("system")} lead={<Icon icon={Monitor} size={14} className="text-text-muted" />}>System</MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={() => { setOpen(false); shellContext(client).openPalette(); }} trail={<span className="type-caption text-text-faint">{formatKeys("mod+k", IS_MAC)}</span>}>
          All commands
        </MenuItem>
        <MenuItem onSelect={() => { setOpen(false); useWorkspace.getState().setShortcutsOpen(true); }} trail={<span className="type-caption text-text-faint">?</span>}>
          Keyboard shortcuts
        </MenuItem>
      </Popover>
    </>
  );
}
