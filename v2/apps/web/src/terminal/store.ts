import { AgentLaunch, SessionId } from "@mos/contracts";
import { useSyncExternalStore } from "react";
import { z } from "zod";

import { leaf, neighbor, PaneNode, panesOf, remove, resize, split, splitAround, type Direction } from "./tree";

const Pane = z.strictObject({
  id: z.string().max(64),
  sessionId: SessionId.nullable(),
  title: z.string().max(120),
  cwd: z.string().max(4096).nullable(),
  agent: AgentLaunch.optional(),
  name: z.string().max(120).optional(),
});
export type Pane = z.infer<typeof Pane>;

const Tab = z.strictObject({
  id: z.string().max(64),
  tree: PaneNode,
  focused: z.string().max(64),
  zoomed: z.boolean(),
  pinned: z.boolean().optional(),
});
export type Tab = z.infer<typeof Tab>;

const Workspace = z.strictObject({
  popup: z.strictObject({ id: z.string().max(64), shown: z.boolean(), zoomed: z.boolean() }).optional(),
  tabs: z.array(Tab).max(32),
  panes: z.record(z.string(), Pane),
  selected: z.string().max(64).nullable(),
  background: z.array(Pane).max(64),
});
export type Workspace = z.infer<typeof Workspace>;

const State = z.record(z.string().max(80), Workspace);
type State = z.infer<typeof State>;

export const maxPanesPerTab = 8;
const storageKey = "mos.terminals";
const empty: Workspace = { tabs: [], panes: {}, selected: null, background: [] };
const listeners = new Set<() => void>();

const read = (): State => {
  try {
    const parsed = State.safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "{}"));
    return parsed.success ? parsed.data : {};
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return {};
  }
};

let state = read();

const newId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;

const save = () => {
  const durable: State = {};
  for (const [key, workspace] of Object.entries(state)) {
    const panes = Object.fromEntries(Object.entries(workspace.panes).filter(([, pane]) => pane.sessionId !== null));
    const tabs = workspace.tabs.flatMap((tab) => {
      let tree: PaneNode | null = tab.tree;
      for (const id of panesOf(tab.tree)) if (!panes[id]) tree = tree && remove(tree, id);
      if (!tree) return [];
      const focused = panesOf(tree).includes(tab.focused) ? tab.focused : (panesOf(tree)[0] ?? tab.focused);
      return [{ ...tab, tree, focused }];
    });
    const popup = workspace.popup && panes[workspace.popup.id] ? workspace.popup : undefined;
    durable[key] = { ...workspace, tabs, panes, popup };
  }
  window.localStorage.setItem(storageKey, JSON.stringify(durable));
};

export const updateWorkspace = (key: string, change: (workspace: Workspace) => Workspace) => {
  const before = state[key] ?? empty;
  const after = change(before);
  if (after === before) return;
  state = { ...state, [key]: after };
  save();
  for (const listener of listeners) listener();
};

const update = updateWorkspace;

export const subscribeWorkspaces = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useAllWorkspaces = () => useSyncExternalStore(subscribeWorkspaces, () => state);

export const useWorkspace = (key: string) => useSyncExternalStore(subscribeWorkspaces, () => state[key] ?? empty);

export const workspaceOf = (key: string) => state[key] ?? empty;

export const selectedTab = (workspace: Workspace) => workspace.tabs.find((tab) => tab.id === workspace.selected);

const blank = (sessionId: SessionId | null = null): Pane => ({ id: newId("pane"), sessionId, title: "", cwd: null });

export const openTab = (key: string, pane: Pane = blank()) =>
  update(key, (workspace) => {
    if (workspace.tabs.length >= 32) return workspace;
    const tab: Tab = { id: newId("tab"), tree: leaf(pane.id), focused: pane.id, zoomed: false };
    const background = workspace.background.filter((entry) => entry.sessionId !== pane.sessionId);
    return {
      ...workspace,
      tabs: [...workspace.tabs, tab],
      panes: { ...workspace.panes, [pane.id]: pane },
      selected: tab.id,
      background,
    };
  });

export const changeTab = (key: string, change: (tab: Tab, workspace: Workspace) => Partial<Workspace> | Tab) =>
  update(key, (workspace) => {
    const tab = selectedTab(workspace);
    if (!tab) return workspace;
    const result = change(tab, workspace);
    if ("tree" in result)
      return { ...workspace, tabs: workspace.tabs.map((entry) => (entry.id === tab.id ? result : entry)) };
    return { ...workspace, ...result };
  });

export const splitFocused = (key: string, direction: Direction) =>
  changeTab(key, (tab, workspace) => {
    if (panesOf(tab.tree).length >= maxPanesPerTab) return tab;
    const pane = { ...blank(), cwd: workspace.panes[tab.focused]?.cwd ?? null };
    const next = { ...tab, tree: split(tab.tree, tab.focused, pane.id, direction), focused: pane.id, zoomed: false };
    return {
      panes: { ...workspace.panes, [pane.id]: pane },
      tabs: workspace.tabs.map((entry) => (entry.id === tab.id ? next : entry)),
    };
  });

export const focusPane = (key: string, paneId: string) =>
  update(key, (workspace) => {
    const tab = workspace.tabs.find((entry) => panesOf(entry.tree).includes(paneId));
    if (!tab || (tab.focused === paneId && workspace.selected === tab.id)) return workspace;
    return {
      ...workspace,
      selected: tab.id,
      tabs: workspace.tabs.map((entry) => (entry.id === tab.id ? { ...entry, focused: paneId } : entry)),
    };
  });

export const moveFocus = (key: string, step: 1 | -1) =>
  changeTab(key, (tab) => ({ ...tab, focused: neighbor(tab.tree, tab.focused, step), zoomed: tab.zoomed }));

export const toggleZoom = (key: string) =>
  changeTab(key, (tab) => (panesOf(tab.tree).length > 1 ? { ...tab, zoomed: !tab.zoomed } : tab));

export const selectTab = (key: string, tabId: string) =>
  update(key, (workspace) => (workspace.selected === tabId ? workspace : { ...workspace, selected: tabId }));

const detach = (workspace: Workspace, ids: readonly string[], keepRunning: boolean) => {
  const panes = { ...workspace.panes };
  const background = [...workspace.background];
  for (const id of ids) {
    const pane = panes[id];
    delete panes[id];
    if (keepRunning && pane?.sessionId) background.unshift(pane);
  }
  return { panes, background: background.slice(0, 64) };
};

export const closePane = (key: string, paneId: string, keepRunning: boolean) =>
  update(key, (workspace) => {
    const tab = workspace.tabs.find((entry) => panesOf(entry.tree).includes(paneId));
    if (paneId === workspace.popup?.id)
      return { ...workspace, ...detach(workspace, [paneId], keepRunning), popup: undefined };
    if (!tab) return workspace;
    const tree = remove(tab.tree, paneId);
    const kept = detach(workspace, [paneId], keepRunning);
    if (!tree) return closeTabIn({ ...workspace, ...kept }, tab.id, keepRunning);
    const focused = tab.focused === paneId ? neighbor(tab.tree, paneId, -1) : tab.focused;
    const next: Tab = {
      ...tab,
      tree,
      focused: focused === paneId ? (panesOf(tree)[0] ?? focused) : focused,
      zoomed: false,
    };
    return { ...workspace, ...kept, tabs: workspace.tabs.map((entry) => (entry.id === tab.id ? next : entry)) };
  });

const closeTabIn = (workspace: Workspace, tabId: string, keepRunning: boolean): Workspace => {
  const index = workspace.tabs.findIndex((tab) => tab.id === tabId);
  const tab = workspace.tabs[index];
  if (!tab) return workspace;
  const tabs = workspace.tabs.filter((entry) => entry.id !== tabId);
  if (!tabs.length && workspace.popup && workspace.panes[workspace.popup.id]) {
    const id = workspace.popup.id;
    tabs.push({ id: newId("tab"), tree: leaf(id), focused: id, zoomed: false });
    workspace = { ...workspace, popup: undefined };
  }
  const selected =
    workspace.selected === tabId ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null) : workspace.selected;
  return { ...workspace, ...detach(workspace, panesOf(tab.tree), keepRunning), tabs, selected };
};

export const closeTab = (key: string, tabId: string) => update(key, (workspace) => closeTabIn(workspace, tabId, true));

export const updatePane = (key: string, paneId: string, change: Partial<Omit<Pane, "id">>) =>
  update(key, (workspace) => {
    const pane = workspace.panes[paneId];
    if (!pane) return workspace;
    const next = { ...pane, ...change };
    if (
      next.sessionId === pane.sessionId &&
      next.title === pane.title &&
      next.agent?.id === pane.agent?.id &&
      next.agent?.reference === pane.agent?.reference &&
      next.cwd === pane.cwd &&
      next.name === pane.name
    )
      return workspace;
    return { ...workspace, panes: { ...workspace.panes, [paneId]: next } };
  });

const pinnedCount = (tabs: readonly Tab[]) => tabs.filter((tab) => tab.pinned).length;

export const pinTab = (key: string, tabId: string) =>
  update(key, (workspace) => {
    const tab = workspace.tabs.find((entry) => entry.id === tabId);
    if (!tab) return workspace;
    const rest = workspace.tabs.filter((entry) => entry.id !== tabId);
    const next = { ...tab, pinned: !tab.pinned };
    rest.splice(pinnedCount(rest), 0, next);
    return { ...workspace, tabs: rest };
  });

export const moveTab = (key: string, tabId: string, step: 1 | -1) =>
  update(key, (workspace) => {
    const index = workspace.tabs.findIndex((entry) => entry.id === tabId);
    const tab = workspace.tabs[index];
    const other = workspace.tabs[index + step];
    if (!tab || !other || Boolean(other.pinned) !== Boolean(tab.pinned)) return workspace;
    const tabs = [...workspace.tabs];
    tabs[index] = other;
    tabs[index + step] = tab;
    return { ...workspace, tabs };
  });

export const canMoveTab = (workspace: Workspace, tabId: string, step: 1 | -1) => {
  const index = workspace.tabs.findIndex((entry) => entry.id === tabId);
  const other = workspace.tabs[index + step];
  return index !== -1 && other !== undefined && Boolean(other.pinned) === Boolean(workspace.tabs[index]?.pinned);
};

export const resizeSplit = (key: string, tabId: string, path: string, ratio: number) =>
  update(key, (workspace) => ({
    ...workspace,
    tabs: workspace.tabs.map((tab) => (tab.id === tabId ? { ...tab, tree: resize(tab.tree, path, ratio) } : tab)),
  }));

export const nudgeSplit = (key: string, direction: Direction, step: number) =>
  changeTab(key, (tab) => {
    const around = splitAround(tab.tree, tab.focused, direction);
    return around ? { ...tab, tree: resize(tab.tree, around.path, around.ratio + step) } : tab;
  });

export const forgetBackground = (key: string, sessionId: SessionId) =>
  update(key, (workspace) => ({
    ...workspace,
    background: workspace.background.filter((pane) => pane.sessionId !== sessionId),
  }));

export const allSessions = (): SessionId[] =>
  Object.values(state)
    .flatMap((workspace) => Object.values(workspace.panes).concat(workspace.background))
    .flatMap((pane) => (pane.sessionId ? [pane.sessionId] : []));

export const openTree = (key: string, tree: PaneNode, panes: readonly Pane[]) =>
  update(key, (workspace) => {
    const [first] = panes;
    const ids = panesOf(tree);
    if (!first || workspace.tabs.length >= 32 || ids.length > maxPanesPerTab) return workspace;
    if (ids.length !== panes.length || !panes.every((pane) => ids.includes(pane.id))) return workspace;
    const tab: Tab = { id: newId("tab"), tree, focused: first.id, zoomed: false };
    return {
      ...workspace,
      tabs: [...workspace.tabs, tab],
      panes: { ...workspace.panes, ...Object.fromEntries(panes.map((pane) => [pane.id, pane])) },
      selected: tab.id,
    };
  });
