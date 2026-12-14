import { terminalLabel, terminalsByAddress } from "@mos/client";
import type { LiveLayout, LiveTab, LiveTerminal, LiveWorld, SessionId } from "@mos/contracts";

import { maxPanesPerTab, openTree, selectTab, workspaceOf, type Pane } from "../terminal/store";
import { leaf, panesOf, type PaneNode } from "../terminal/tree";

export const liveWorkspaceKey = (spaceId: string) => `space:${spaceId}`;

const attachable = (layout: LiveLayout, byAddress: ReadonlyMap<string, LiveTerminal>): LiveLayout | null => {
  if (layout.kind === "pane") return byAddress.get(layout.address)?.sessionId ? layout : null;
  const children = layout.children.flatMap((child) => {
    const node = attachable(child.node, byAddress);
    return node ? [{ ...child, node }] : [];
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0]?.node ?? null;
  return { ...layout, children };
};

const toTree = (layout: LiveLayout, panes: Pane[], byAddress: ReadonlyMap<string, LiveTerminal>): PaneNode | null => {
  if (layout.kind === "pane") {
    const terminal = byAddress.get(layout.address);
    if (!terminal?.sessionId || panes.length >= maxPanesPerTab) return null;
    const pane: Pane = {
      id: `pane-${crypto.randomUUID()}`,
      sessionId: terminal.sessionId,
      title: terminalLabel(terminal),
      cwd: terminal.cwd,
    };
    panes.push(pane);
    return leaf(pane.id);
  }
  return layout.children.reduce<PaneNode | null>((tree, child) => {
    const next = toTree(child.node, panes, byAddress);
    if (!tree) return next;
    if (!next) return tree;
    return { kind: "split", direction: layout.direction, a: tree, b: next };
  }, null);
};

const tabWith = (key: string, sessionIds: readonly SessionId[]) => {
  const workspace = workspaceOf(key);
  return workspace.tabs.find((tab) =>
    panesOf(tab.tree).some((paneId) => {
      const sessionId = workspace.panes[paneId]?.sessionId;
      return sessionId ? sessionIds.includes(sessionId) : false;
    }),
  );
};

export const openLiveTab = (key: string, tab: LiveTab, world: LiveWorld) => {
  const byAddress = terminalsByAddress(world);
  const sessionIds = tab.terminals.flatMap((address) => byAddress.get(address)?.sessionId ?? []);
  const existing = tabWith(key, sessionIds);
  if (existing) return selectTab(key, existing.id);
  const layout = attachable(tab.layout, byAddress);
  if (!layout) return;
  const panes: Pane[] = [];
  const tree = toTree(layout, panes, byAddress);
  if (tree) openTree(key, tree, panes);
};

export const openLiveTerminal = (key: string, terminal: LiveTerminal) => {
  if (!terminal.sessionId) return;
  const existing = tabWith(key, [terminal.sessionId]);
  if (existing) return selectTab(key, existing.id);
  const pane: Pane = {
    id: `pane-${crypto.randomUUID()}`,
    sessionId: terminal.sessionId,
    title: terminalLabel(terminal),
    cwd: terminal.cwd,
  };
  openTree(key, leaf(pane.id), [pane]);
};
