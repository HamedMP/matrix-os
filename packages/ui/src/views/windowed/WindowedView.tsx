"use client";

import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { closeWindow, focusWindow, keyOf, minimizeWindow, openWindow, taskbarItems, toggleMaximizeWindow, type WindowBounds, type XpLayout, type XpItemRef } from "../xp-classic/model";
import { useXpLayout, type XpLayoutStore } from "../xp-classic/useXpLayout";

export interface WindowedTerminalList { workspaces: { id: string; scope: string; tabs: { id: string; name: string; status: string }[] }[] }
export interface WindowedStartEntry { ref: XpItemRef; title: string }

export interface WindowFrameProps {
  item: XpItemRef;
  computerLabel?: string;
  title: string; active: boolean; x: number; y: number; w: number; h: number; z: number;
  maximized: boolean; onToggleMaximize(): void;
  onFocus(): void; onMinimize(): void; onClose(): void; children: ReactNode;
}
interface DesktopActions {
  /** Available Studio host destinations and its current agent activity summary. */
  onOpenPane?(pane: "agents" | "files"): void;
  activityLabel?: string;
}

export interface TaskbarProps extends DesktopActions {
  tasks: { key: string; title: string; active: boolean; minimized: boolean }[];
  entries: { chats: WindowedStartEntry[]; terminals: WindowedStartEntry[] };
  clock: string;
  onTask(key: string): void;
  onOpen(ref: XpItemRef): void;
  onSwitchView?(): void;
  onSettings?(): void;
}

/** What a host passes to a windowed skin (XP Classic, Win11). */
export interface WindowedViewProps extends DesktopActions {
  computerLabel?: string;
  /** terminal.tabs.list on this computer. */
  loadTerminals(): Promise<WindowedTerminalList>;
  /** The view's own views.state slot. */
  layoutStore: XpLayoutStore;
  /** The same chats Studio lists, by id (from the host until chats.* is on the public API). */
  chats?: readonly { id: string; title: string }[];
  /** The host's chat or terminal surface for an id: the same component Studio shows. */
  renderItem(ref: XpItemRef): ReactNode;
  onSwitchView?(): void;
  onSettings?(): void;
}

const formatClock = (date: Date) => date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const NO_CHATS: readonly { id: string; title: string }[] = [];

/**
 * A skin over the same chats and terminals as Studio (spec 2773 V10): windows
 * from the shared layout model, a taskbar and Start menu from the skin.
 */
export function WindowedView({ loadTerminals, layoutStore, chats = NO_CHATS, renderItem, onSwitchView, onSettings, onOpenPane, activityLabel, computerLabel, label, className, background, initialBounds, Frame, Taskbar }: WindowedViewProps & {
  initialBounds?(layout: XpLayout, ref: XpItemRef): WindowBounds;
  label: string; className?: string; background: string; Frame: ComponentType<WindowFrameProps>; Taskbar: ComponentType<TaskbarProps>;
}) {
  const { layout, update, conflict, keepMine, takeTheirs } = useXpLayout(layoutStore);
  const [terminals, setTerminals] = useState<WindowedTerminalList | null>(null);
  const [clock, setClock] = useState(() => formatClock(new Date()));

  useEffect(() => {
    let active = true;
    loadTerminals().then(
      (list) => { if (active) setTerminals(list); },
      (error: unknown) => console.warn("[windowed-view] terminals unavailable", error instanceof Error ? error.name : "UnknownError"),
    );
    return () => { active = false; };
  }, [loadTerminals]);

  useEffect(() => {
    const timer = setInterval(() => setClock(formatClock(new Date())), 30_000);
    return () => clearInterval(timer);
  }, []);

  const entries = useMemo(() => ({
    chats: chats.map((chat): WindowedStartEntry => ({ ref: { kind: "chat", id: chat.id }, title: chat.title })),
    terminals: (terminals?.workspaces ?? []).flatMap((workspace) => workspace.tabs.map((tab): WindowedStartEntry => ({
      ref: { kind: "terminal", id: tab.id, workspaceId: workspace.id },
      title: workspace.scope === "main" ? tab.name : `${workspace.scope} · ${tab.name}`,
    }))),
  }), [chats, terminals]);
  const titles = useMemo(() => new Map([...entries.chats, ...entries.terminals].map((entry) => [keyOf(entry.ref), entry.title])), [entries]);
  const titleOf = (key: string, ref: XpItemRef) => titles.get(key) ?? (ref.kind === "chat" ? "Chat" : "Terminal");

  return (
    <div className={className} aria-label={label} style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden", background }}>
      {layout.windows.map((window, index) => window.minimized ? null : (
        <Frame key={window.key} item={window.ref} {...(computerLabel ? { computerLabel } : {})} title={titleOf(window.key, window.ref)} active={layout.focused === window.key}
          x={window.x} y={window.y} w={window.w} h={window.h} z={index + 1}
          onFocus={() => update((current) => current.focused === window.key && current.windows.at(-1)?.key === window.key ? current : focusWindow(current, window.key))}
          maximized={window.maximized === true}
          onToggleMaximize={() => update(current => toggleMaximizeWindow(current, window.key))}
          onMinimize={() => update((current) => minimizeWindow(current, window.key))}
          onClose={() => update((current) => closeWindow(current, window.key))}>
          {renderItem(window.ref)}
        </Frame>
      ))}
      {conflict ? (
        // Overlays the desktop (no layout shift); the local layout stays until the user picks.
        <div role="status" aria-label="Layout changed on another device" style={{ position: "absolute", top: 8, left: "50%", transform: "translateX(-50%)", zIndex: 10_002,
          display: "flex", alignItems: "center", gap: 8, padding: "6px 10px", borderRadius: 6, background: "rgba(20,20,20,0.88)", color: "#fff", font: "12px system-ui, sans-serif" }}>
          <span>Layout changed on another device</span>
          <button type="button" onClick={() => void keepMine()}>Keep mine</button>
          <button type="button" onClick={() => void takeTheirs()}>Use theirs</button>
        </div>
      ) : null}
      <Taskbar
        tasks={taskbarItems(layout).map((task) => ({ key: task.key, title: titleOf(task.key, task.ref), active: task.active, minimized: task.minimized }))}
        entries={entries}
        clock={clock}
        {...(onOpenPane ? { onOpenPane } : {})}
        {...(activityLabel ? { activityLabel } : {})}
        onTask={(key) => update((current) => current.focused === key && !current.windows.find((w) => w.key === key)?.minimized ? minimizeWindow(current, key) : focusWindow(current, key))}
        onOpen={(ref) => update((current) => openWindow(current, ref, initialBounds?.(current, ref)))}
        {...(onSwitchView ? { onSwitchView } : {})}
        {...(onSettings ? { onSettings } : {})}
      />
    </div>
  );
}
