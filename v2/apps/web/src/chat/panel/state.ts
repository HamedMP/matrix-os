import { SessionId } from "@mos/contracts";
import { useSyncExternalStore } from "react";
import { z } from "zod";

export const PanelKind = z.enum(["terminal", "files", "diff", "side-chat"]);
export type PanelKind = z.infer<typeof PanelKind>;

const PanelTab = z.object({
  id: z.string().regex(/^[a-z0-9-]{8,64}$/),
  kind: PanelKind,
  sessionId: SessionId.nullable().default(null),
  path: z.string().max(4096).nullable().default(null),
  title: z.string().max(120).nullable().default(null),
});
export type PanelTab = z.infer<typeof PanelTab>;

const ChatPanel = z.object({
  open: z.boolean(),
  maximized: z.boolean(),
  tabs: PanelTab.array().max(12),
  active: z.string().max(64).nullable(),
});
export type ChatPanel = z.infer<typeof ChatPanel>;

export const Dock = z.enum(["right", "bottom"]);
export type Dock = z.infer<typeof Dock>;

const Layout = z.object({
  dock: Dock,
  ratio: z.object({ right: z.number().min(0.2).max(0.8), bottom: z.number().min(0.2).max(0.8) }),
});
export type Layout = z.infer<typeof Layout>;

const Stored = z.object({ layout: Layout, chats: z.record(z.string().max(64), ChatPanel) });
type Stored = z.infer<typeof Stored>;

const storageKey = "mos.chat-panels";
const maxChats = 200;
export const closedPanel: ChatPanel = { open: false, maximized: false, tabs: [], active: null };
const initial: Stored = { layout: { dock: "right", ratio: { right: 0.42, bottom: 0.4 } }, chats: {} };
const listeners = new Set<() => void>();

const read = (): Stored => {
  try {
    const parsed = Stored.safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "null"));
    return parsed.success ? parsed.data : initial;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return initial;
  }
};

let state = read();

const publish = (next: Stored) => {
  const ids = Object.keys(next.chats);
  const chats =
    ids.length > maxChats ? Object.fromEntries(Object.entries(next.chats).slice(ids.length - maxChats)) : next.chats;
  state = { ...next, chats };
  window.localStorage.setItem(storageKey, JSON.stringify(state));
  for (const listener of listeners) listener();
};

const patch = (chatId: string, change: (panel: ChatPanel) => ChatPanel) => {
  const before = state.chats[chatId] ?? closedPanel;
  const after = change(before);
  if (after !== before) publish({ ...state, chats: { ...state.chats, [chatId]: after } });
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const usePanel = (chatId: string) => useSyncExternalStore(subscribe, () => state.chats[chatId] ?? closedPanel);
export const usePanelLayout = () => useSyncExternalStore(subscribe, () => state.layout);
export const panelOf = (chatId: string) => state.chats[chatId] ?? closedPanel;

export const togglePanel = (chatId: string) => patch(chatId, (panel) => ({ ...panel, open: !panel.open }));
export const closePanel = (chatId: string) =>
  patch(chatId, (panel) => (panel.open ? { ...panel, open: false } : panel));
export const toggleMaximized = (chatId: string) =>
  patch(chatId, (panel) => (panel.open ? { ...panel, maximized: !panel.maximized } : panel));

const single = new Set<PanelKind>(["terminal", "files", "diff"]);

export const addPanelTab = (chatId: string, kind: PanelKind) => {
  const existing = single.has(kind) ? panelOf(chatId).tabs.find((tab) => tab.kind === kind) : undefined;
  const id = existing?.id ?? crypto.randomUUID();
  patch(chatId, (panel) => {
    if (existing) return { ...panel, open: true, active: id };
    const tab: PanelTab = { id, kind, sessionId: null, path: null, title: null };
    return { ...panel, open: true, tabs: [...panel.tabs, tab].slice(-12), active: id };
  });
  return id;
};

export const selectPanelTab = (chatId: string, tabId: string) =>
  patch(chatId, (panel) => (panel.active === tabId ? panel : { ...panel, active: tabId }));

export const closePanelTab = (chatId: string, tabId: string) =>
  patch(chatId, (panel) => {
    const index = panel.tabs.findIndex((tab) => tab.id === tabId);
    if (index === -1) return panel;
    const tabs = panel.tabs.filter((tab) => tab.id !== tabId);
    const neighbour = tabs[Math.min(index, tabs.length - 1)];
    const active = panel.active === tabId ? (neighbour?.id ?? null) : panel.active;
    return {
      ...panel,
      tabs,
      active,
      open: tabs.length > 0 && panel.open,
      maximized: tabs.length > 0 && panel.maximized,
    };
  });

export const updatePanelTab = (
  chatId: string,
  tabId: string,
  change: Partial<Pick<PanelTab, "sessionId" | "path" | "title">>,
) =>
  patch(chatId, (panel) => ({
    ...panel,
    tabs: panel.tabs.map((tab) => (tab.id === tabId ? { ...tab, ...change } : tab)),
  }));

export const setDock = (dock: Dock) => {
  if (state.layout.dock !== dock) publish({ ...state, layout: { ...state.layout, dock } });
};

export const setRatio = (dock: Dock, ratio: number) =>
  publish({ ...state, layout: { ...state.layout, ratio: { ...state.layout.ratio, [dock]: ratio } } });
