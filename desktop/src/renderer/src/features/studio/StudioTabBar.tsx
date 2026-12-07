// Studio tab strip: 26px pills, new-tab button, pane actions menu and the
// right panel toggle. Pill, close-button and menu recipes are ported from Orca
// (MIT, Copyright (c) 2026 Lovecast Inc.): tab-bar/strip/drop-indicator.ts,
// terminal-tabs/SortableTab.tsx, ui/menu-item.ts, ui/menu-surface.ts.
// See THIRD_PARTY_NOTICES.md.
import type { ReactNode } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Blocks, Ellipsis, Files, Globe, MessageSquare, PanelRight, Plus, Settings, SquareTerminal, X, FolderGit2, Command } from "lucide-react";
import { useTabs, type Tab } from "../../stores/tabs";
import { useStudioLayout } from "../../stores/studio-layout";
import { useUi } from "../../stores/ui";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { SidebarToggleIcon } from "./studio-parts";
import { ICON_STROKE } from "./studio-model";

function tabIcon(tab: Tab): ReactNode {
  const props = { size: 12, strokeWidth: 2, className: "studio-tab-icon", "aria-hidden": true } as const;
  switch (tab.kind) {
    case "terminal":
    case "terminals": return <SquareTerminal {...props} />;
    case "chat":
    case "work": return <MessageSquare {...props} />;
    case "project":
    case "projects": return <FolderGit2 {...props} />;
    case "settings": return <Settings {...props} />;
    case "browser": return <Globe {...props} />;
    case "files": return <Files {...props} />;
    default: return <Blocks {...props} />;
  }
}

export function RightPanelToggle() {
  const open = useStudioLayout((s) => s.rightPanelOpen);
  return (
    <button type="button" className="studio-sidebar-toggle studio-right-toggle" aria-label="Toggle right sidebar" title="Toggle right sidebar (⌥⌘B)"
      aria-pressed={open} onClick={() => useStudioLayout.getState().toggleRightPanel()}>
      <SidebarToggleIcon side="right" />
    </button>
  );
}

function PaneActions({ activeTab }: { activeTab: Tab | undefined }) {
  const tabs = useTabs((s) => s.tabs);
  const closeOthers = () => {
    const { closeTab } = useTabs.getState();
    for (const tab of tabs) if (tab.id !== activeTab?.id && tab.closable) closeTab(tab.id);
  };
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="studio-pane-actions" aria-label="Pane actions" title="Pane actions">
          <Ellipsis size={16} strokeWidth={ICON_STROKE} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className="studio-menu" style={{ zIndex: DESKTOP_Z_INDEX.popover }}>
          <DropdownMenu.Item className="studio-menu-item" disabled={!activeTab?.closable}
            onSelect={() => { if (activeTab) useTabs.getState().closeTab(activeTab.id); }}>
            <X /> Close tab <span className="studio-menu-shortcut">⌘W</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item className="studio-menu-item" onSelect={closeOthers}>
            <X /> Close other tabs
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="studio-menu-separator" />
          <DropdownMenu.Item className="studio-menu-item" onSelect={() => useStudioLayout.getState().toggleRightPanel()}>
            <PanelRight /> Toggle files panel <span className="studio-menu-shortcut">⌥⌘B</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item className="studio-menu-item" onSelect={() => useUi.getState().setPaletteOpen(true)}>
            <Command /> Command palette <span className="studio-menu-shortcut">⌘K</span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function StudioTabBar({ leading, activeTab, controlsHostRef, onNewTerminal }: {
  leading: ReactNode;
  activeTab: Tab | undefined;
  controlsHostRef: (el: HTMLDivElement | null) => void;
  onNewTerminal: () => void;
}) {
  const tabs = useTabs((s) => s.tabs);
  const activeTabId = useTabs((s) => s.activeTabId);
  const rightPanelOpen = useStudioLayout((s) => s.rightPanelOpen);
  return (
    <div className="studio-tabbar titlebar-drag">
      {leading}
      <div className="studio-tab-strip" role="tablist" aria-label="Open tabs">
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          return (
            <div key={tab.id} className="studio-tab" data-active={active || undefined}>
              <button type="button" role="tab" aria-selected={active} className="studio-tab-main" onClick={() => useTabs.getState().focusTab(tab.id)}>
                {tabIcon(tab)}
                <span className="studio-tab-label">{tab.title}</span>
              </button>
              {tab.closable ? (
                <button type="button" className="studio-tab-close" aria-label={`Close tab ${tab.title}`} onClick={() => useTabs.getState().closeTab(tab.id)}>
                  <X size={12} strokeWidth={2} />
                </button>
              ) : null}
            </div>
          );
        })}
        <button type="button" className="studio-new-tab" aria-label="New tab" title="New terminal" onClick={onNewTerminal}>
          <Plus size={14} strokeWidth={ICON_STROKE} />
        </button>
      </div>
      <div className="studio-tabbar-spacer" />
      <div ref={controlsHostRef} className="studio-tab-tools" />
      <PaneActions activeTab={activeTab} />
      {rightPanelOpen ? null : <RightPanelToggle />}
    </div>
  );
}
