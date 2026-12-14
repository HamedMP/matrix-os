import { liveSpaces, terminalLabel, terminalsByAddress, type ComputersState } from "@mos/client";
import type { ComputerId, LiveLayout, LiveTab, LiveTerminal, LiveWorld, Session, SessionId } from "@mos/contracts";

import { toast } from "@mos/ui/lib/toast";
import type { useRouter } from "@tanstack/react-router";
import { focusPane, openTab, maxPanesPerTab, openTree, selectTab, workspaceOf, type Pane } from "../terminal/store";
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
      title: terminalLabel(terminal).slice(0, 120),
      cwd: terminal.cwd,
    };
    panes.push(pane);
    return leaf(pane.id);
  }
  let total = 0;
  return layout.children.reduce<PaneNode | null>((tree, child) => {
    const next = toTree(child.node, panes, byAddress);
    if (!next) return tree;
    const previous = total;
    total += child.weight || 1;
    if (!tree) return next;
    return {
      kind: "split",
      direction: layout.direction,
      a: tree,
      b: next,
      ratio: Math.max(0.1, Math.min(0.9, previous / total)),
    };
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
  if (existing) {
    const paneId = panesOf(existing.tree).find((id) => workspaceOf(key).panes[id]?.sessionId === terminal.sessionId);
    if (paneId) focusPane(key, paneId);
    return;
  }
  const pane: Pane = {
    id: `pane-${crypto.randomUUID()}`,
    sessionId: terminal.sessionId,
    title: terminalLabel(terminal).slice(0, 120),
    cwd: terminal.cwd,
  };
  openTree(key, leaf(pane.id), [pane]);
};

export const openLiveSession = (router: ReturnType<typeof useRouter>, state: ComputersState, session: Session) => {
  const world = state.live[session.computerId]?.world;
  const terminal = world?.terminals.find((t) => t.sessionId === session.id);
  if (!world || !terminal) return false;
  const byAddress = terminalsByAddress(world);
  const spaces = liveSpaces(state).filter((ref) => ref.computer.id === session.computerId);
  let current: LiveTerminal | undefined = terminal;
  const seen = new Set<string>();
  while (current && !seen.has(current.address)) {
    const address: string = current.address;
    seen.add(address);
    const owner = spaces.find((ref) => ref.space.tabs.some((tab) => tab.terminals.includes(address)));
    if (owner) {
      openLiveTerminal(liveWorkspaceKey(owner.id), terminal);
      void router.navigate({ to: "/spaces/$spaceId", params: { spaceId: owner.id }, search: {} });
      return true;
    }
    current = current.parent ? byAddress.get(current.parent) : undefined;
  }
  openLiveTerminal(`computer:${session.computerId}`, terminal);
  void router.navigate({ to: "/computers/$computerId", params: { computerId: session.computerId }, search: {} });
  return true;
};

export const openChildPane = (
  router: ReturnType<typeof useRouter>,
  computerId: ComputerId,
  sessionId: SessionId,
  title: string,
) => {
  const key = `computer:${computerId}`;
  const pane = Object.values(workspaceOf(key).panes).find((p) => p.sessionId === sessionId);
  if (pane) focusPane(key, pane.id);
  else if (workspaceOf(key).tabs.length >= 32) {
    toast({ title: "Close a terminal tab before opening another", tone: "failed" });
    return;
  } else openTab(key, { id: `pane-${crypto.randomUUID()}`, sessionId, title: title.slice(0, 120), cwd: null });
  void router.navigate({ to: "/computers/$computerId", params: { computerId }, search: {} });
};
