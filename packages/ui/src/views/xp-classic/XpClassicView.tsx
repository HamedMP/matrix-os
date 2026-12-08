"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { closeWindow, focusWindow, keyOf, minimizeWindow, openWindow, taskbarItems, type XpItemRef } from "./model";
import { useXpLayout, type XpLayoutStore } from "./useXpLayout";
import { XpTaskbar, type XpStartEntry } from "./XpTaskbar";
import { XpWindowFrame } from "./XpWindowFrame";
import { XP } from "./tokens";

export interface XpTerminalList { workspaces: { id: string; scope: string; tabs: { id: string; name: string; status: string }[] }[] }

export interface XpClassicViewProps {
  /** terminal.tabs.list on this computer. */
  loadTerminals(): Promise<XpTerminalList>;
  /** The view's own views.state slot (see xpClassicSourcesFor). */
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

/** XP Classic (view:matrix.xp-classic, spec 2773 V10): a skin over the same chats and terminals as Studio. */
export function XpClassicView({ loadTerminals, layoutStore, chats = NO_CHATS, renderItem, onSwitchView, onSettings }: XpClassicViewProps) {
  const { layout, update } = useXpLayout(layoutStore);
  const [terminals, setTerminals] = useState<XpTerminalList | null>(null);
  const [clock, setClock] = useState(() => formatClock(new Date()));

  useEffect(() => {
    let active = true;
    loadTerminals().then(
      (list) => { if (active) setTerminals(list); },
      (error: unknown) => console.warn("[xp-classic] terminals unavailable", error instanceof Error ? error.name : "UnknownError"),
    );
    return () => { active = false; };
  }, [loadTerminals]);

  useEffect(() => {
    const timer = setInterval(() => setClock(formatClock(new Date())), 30_000);
    return () => clearInterval(timer);
  }, []);

  const entries = useMemo(() => ({
    chats: chats.map((chat): XpStartEntry => ({ ref: { kind: "chat", id: chat.id }, title: chat.title })),
    terminals: (terminals?.workspaces ?? []).flatMap((workspace) => workspace.tabs.map((tab): XpStartEntry => ({
      ref: { kind: "terminal", id: tab.id, workspaceId: workspace.id },
      title: workspace.scope === "main" ? tab.name : `${workspace.scope} · ${tab.name}`,
    }))),
  }), [chats, terminals]);
  const titles = useMemo(() => new Map([...entries.chats, ...entries.terminals].map((entry) => [keyOf(entry.ref), entry.title])), [entries]);
  const titleOf = (key: string, ref: XpItemRef) => titles.get(key) ?? (ref.kind === "chat" ? "Chat" : "Terminal");

  return (
    <div aria-label="XP Classic" style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden", background: XP.desktop }}>
      {layout.windows.map((window, index) => window.minimized ? null : (
        <XpWindowFrame key={window.key} title={titleOf(window.key, window.ref)} active={layout.focused === window.key}
          x={window.x} y={window.y} w={window.w} h={window.h} z={index + 1}
          onFocus={() => update((current) => current.focused === window.key && current.windows.at(-1)?.key === window.key ? current : focusWindow(current, window.key))}
          onMinimize={() => update((current) => minimizeWindow(current, window.key))}
          onClose={() => update((current) => closeWindow(current, window.key))}>
          {renderItem(window.ref)}
        </XpWindowFrame>
      ))}
      <XpTaskbar
        tasks={taskbarItems(layout).map((task) => ({ key: task.key, title: titleOf(task.key, task.ref), active: task.active, minimized: task.minimized }))}
        entries={entries}
        clock={clock}
        onTask={(key) => update((current) => current.focused === key && !current.windows.find((w) => w.key === key)?.minimized ? minimizeWindow(current, key) : focusWindow(current, key))}
        onOpen={(ref) => update((current) => openWindow(current, ref))}
        {...(onSwitchView ? { onSwitchView } : {})}
        {...(onSettings ? { onSettings } : {})}
      />
    </div>
  );
}
