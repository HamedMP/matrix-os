import type { StudioStatusKind } from "../icon-map.js";
import type { SidebarRow, TreeSession } from "./session-tree.js";
import { sidebarRollup, type SidebarLifecycleFacts, type SidebarPrFact } from "./sidebar-shelves.js";

/**
 * Sidebar option A slice 2 (requests/sidebar-option-a.md "Row seam"; Figma 95.1 `3566:282258`, 95.14 `3592:731`):
 * one computer's terminals, WS-4 agent nodes, split panes and discovered Herdr terminals as a forest of items. Every
 * grouping places the top items and flattens their children, so agents keep their subagents and terminals and splits
 * keep their panes in every Group by. Pure.
 *
 * Seam decisions:
 * - A terminal appears once. Splits claim their panes' terminals first (the view the user opened); then an agent node
 *   links the terminal with the same `workspaceId:tabId` AND the same physical incarnation. A missing or different
 *   incarnation is a different terminal: it stays unlinked and the agent shows without a terminal (inert).
 * - Subagents nest under `parentNodeId` only on the same computer and runtime slot. A missing parent or a cycle puts the
 *   node at the top, logged once. A node that is neither linked nor live is not shown; its children move up to the
 *   nearest shown ancestor.
 * - An agent whose terminal is a split's pane is that pane: the pane carries a link to the agent and the agent's
 *   children nest under the pane.
 * - A `shell` node (a plain terminal an agent started) is a terminal row under its parent agent.
 */

export const sidebarTerminalKey = (computerId: string, terminalId: string) => `t:${computerId}:${terminalId}`;
export const sidebarAgentKey = (computerId: string, nodeId: string) => `a:${computerId}:${nodeId}`;
/** `terminalId` is the pane terminal's canonical `workspaceId:tabId`. */
export const sidebarPaneKey = (computerId: string, terminalId: string, paneId: string) => `p:${computerId}:${terminalId}:${paneId}`;
export const sidebarHerdrKey = (computerId: string, session: string, address: string) => `h:${computerId}:${session}:${address}`;

/** Bounds: nodes and splits per computer, panes per split (Herdr caps a tab at 16), nesting below a top item. */
export const SIDEBAR_MAX_AGENTS = 1_000;
export const SIDEBAR_MAX_SPLITS = 64;
export const SIDEBAR_MAX_PANES = 16;
export const SIDEBAR_MAX_NESTING = 6;

/** One WS-4 inventory node (agent or subagent), as the host adapters map it (`sidebarAgentsFromNodes`). */
export interface SidebarAgentSource extends Pick<TreeSession, "git"> {
  spaceIds?: readonly string[] | null;
  spaceExclusions?: readonly string[];
  /** The sidebar computer id (`computer:<slot>`). */
  computerId: string;
  /** The runtime slot whose inventory listed it; parents only adopt within the same slot. */
  runtimeSlot?: string;
  nodeId: string;
  parentNodeId?: string | null;
  title: string;
  status: StudioStatusKind;
  /** The node's terminal, canonical `workspaceId:tabId`, and its physical incarnation. */
  terminalId?: string | null;
  incarnation?: string | null;
  harness?: string | null;
  /** Starting or live; a node that is neither, and has no listed terminal, is not shown. */
  live?: boolean;
  meta?: string;
  updatedAt?: string | null;
  /** Its pull request, when known (an open one puts it on Review). */
  pr?: SidebarPrFact | null;
  /** Snooze and settle facts (Inbox); WS-4 does not send them yet. */
  lifecycle?: SidebarLifecycleFacts | null;
}

/** A Studio terminal tab the user split (Web TerminalApp pane trees, Electron studio-pane-trees). */
export interface SidebarSplitSource {
  id: string;
  /** The terminal the tab opened with. */
  originTerminalId: string;
  panes: readonly { paneId: string; terminalId: string; title?: string }[];
}

/** A terminal in one of the owner's Herdr sessions (GET /api/terminal/herdr-import), read-only. */
export interface SidebarHerdrDiscovered {
  address: string;
  title: string;
  spaceId: string | null;
  spaceName: string | null;
  tabId: string | null;
  tabName: string | null;
  adopted: boolean;
  agent?: string | null;
  process?: string | null;
  cwd?: string | null;
}

export interface SidebarHerdrSource {
  sessions: readonly { session: string; terminals: readonly SidebarHerdrDiscovered[] }[];
  /** The host also listed adopted workspaces (`scopes=herdr`): discovered terminals already adopted are not repeated. */
  adoptedLoaded: boolean;
}

/** Verified presentation identity. These ids group rows and never replace the terminal attach key. */
export interface SidebarWorkspaceTab {
  workspaceId?: string | null;
  workspaceName?: string | null;
  tabId?: string | null;
  tabName?: string | null;
}

/** The terminal fields the forest reads (SidebarTerminalSource satisfies it). */
export interface ForestTerminal extends Pick<TreeSession, "currentAction" | "git"> {
  id: string;
  title: string;
  status: StudioStatusKind;
  meta?: string;
  kind?: TreeSession["kind"];
  incarnation?: string;
  ref?: TreeSession["ref"];
  projectId?: string | null;
  cwd?: string | null;
  /** The folder it is in now (home-relative, "" = home), already matched by the host; null or absent = unknown. */
  currentFolder?: string | null;
  pr?: SidebarPrFact | null;
  lifecycle?: SidebarLifecycleFacts | null;
  updatedAt?: string | null;
  /** WS-1: the program's exit code once it ended (null: ended without one). */
  exitCode?: number | null;
  agent?: string | null;
  process?: string | null;
  workspaceTab?: SidebarWorkspaceTab;
  agentSessionTitle?: string | null;
  /** Basename for Agents display only. It never identifies a folder the host can open. */
  agentFolderLabel?: string;
  /** Resolved identity of the foreground process. Null explicitly means shell or an unknown program. */
  foregroundAgent?: string | null;
  parentTerminalId?: string | null;
  herdrSession?: string | null;
  herdrSpaceId?: string | null;
  herdrSpace?: string | null;
  herdrTabId?: string | null;
  herdrTab?: string | null;
  spaceId?: string | null;
  /** Every user space holding it (WS-1 multi-membership); wins over `spaceId` when set. */
  spaceIds?: readonly string[] | null;
  spaceExclusions?: readonly string[];
  /** The checkout (worktree) it runs in; null or absent is the project's main checkout. */
  checkout?: string | null;
}

export interface ForestComputer {
  id: string;
  projects: readonly { id: string; name: string }[];
  terminals: readonly ForestTerminal[];
  splits?: readonly SidebarSplitSource[];
  herdr?: SidebarHerdrSource | null;
}

export interface ForestItem {
  kind: "terminal" | "agent" | "split" | "pane" | "herdr" | "tab";
  key: string;
  computerId: string;
  title: string;
  status: StudioStatusKind;
  updatedAt?: string | null;
  /** The terminal this row opens (agent: its linked terminal; split: the origin; pane: the pane's). */
  terminal?: ForestTerminal;
  /** Where the item is placed in a grouping (space, project, folder, Herdr session). */
  anchor?: ForestTerminal | null;
  node?: SidebarAgentSource;
  role?: "agent" | "subagent";
  panes?: number;
  paneId?: string;
  herdr?: SidebarHerdrDiscovered & { session: string };
  /** An agent whose terminal id the computer lists for another program or agent: opening it would show something else. */
  staleTerminal?: boolean;
  children: ForestItem[];
}

/** Logged once per key, so a broken inventory does not flood the console on every poll. */
const logged = new Set<string>();
function logOnce(key: string, message: string): void {
  if (logged.has(key)) return;
  if (logged.size >= 256) logged.delete(logged.values().next().value!);
  logged.add(key);
  console.warn(`[studio] sidebar: ${message}`);
}

const ACTIVE: ReadonlySet<StudioStatusKind> = new Set(["working", "needs-you"]);

/** Any item in the subtree working or needing the person (roll-up). */
export function forestActive(item: ForestItem): boolean {
  return ACTIVE.has(item.status) || item.children.some(forestActive);
}

export function forestSize(item: ForestItem): number {
  return 1 + item.children.reduce((sum, child) => sum + forestSize(child), 0);
}

function terminalItem(computerId: string, terminal: ForestTerminal, children: ForestItem[] = []): ForestItem {
  return { kind: "terminal", key: sidebarTerminalKey(computerId, terminal.id), computerId, title: terminal.title, status: terminal.status, updatedAt: terminal.updatedAt, terminal, anchor: terminal, children };
}

/** Native terminal relations fill in the rows that splits and agent inventory have not already claimed. */
function nestNativeTerminals(items: ForestItem[], includeSplitParents: boolean): ForestItem[] {
  if (!items.some((item) => item.kind === "terminal" && item.terminal?.parentTerminalId)) return items;
  const byId = new Map<string, ForestItem>();
  for (const item of items) {
    if (item.kind === "terminal" && item.terminal) byId.set(item.terminal.id, item);
    if (includeSplitParents && item.kind === "split") {
      for (const pane of item.children) {
        if (pane.anchor) byId.set(pane.anchor.id, pane);
      }
    }
  }
  const parentOf = (item: ForestItem) => {
    const id = item.kind === "terminal" ? item.terminal?.parentTerminalId : null;
    return id ? byId.get(id) : undefined;
  };
  return items.filter((item) => {
    if (item.kind !== "terminal") return true;
    const parent = parentOf(item);
    if (!parent) return true;
    let depth = 1;
    for (let ancestor: ForestItem | undefined = parent; ancestor; ancestor = parentOf(ancestor)) {
      if (ancestor === item || depth > SIDEBAR_MAX_NESTING) return true;
      depth += 1;
      if (ancestor.kind === "pane" && depth > SIDEBAR_MAX_NESTING) return true;
    }
    parent.children.push(item);
    return false;
  });
}

export function computerForest(computer: ForestComputer, agents: readonly SidebarAgentSource[] = [], includeSplitParents = false): ForestItem[] {
  const terminals = computer.terminals;
  const byId = new Map(terminals.map((terminal) => [terminal.id, terminal]));

  // 1. Splits claim their panes' terminals.
  interface Split { source: SidebarSplitSource; panes: Array<{ paneId: string; terminalId: string; title: string }> }
  const splitOf = new Map<string, { split: Split; index: number }>();
  const splits: Split[] = [];
  for (const source of (computer.splits ?? []).slice(0, SIDEBAR_MAX_SPLITS)) {
    const panes = source.panes.slice(0, SIDEBAR_MAX_PANES)
      .filter((pane, index, all) => !splitOf.has(pane.terminalId) && all.findIndex((other) => other.terminalId === pane.terminalId) === index)
      .map((pane) => ({ paneId: pane.paneId, terminalId: pane.terminalId, title: byId.get(pane.terminalId)?.title ?? pane.title ?? "Terminal" }));
    if (panes.length < 2) continue;
    const split: Split = { source, panes };
    splits.push(split);
    panes.forEach((pane, index) => splitOf.set(pane.terminalId, { split, index }));
  }

  // 2. Agent nodes on this computer link the terminal with the same ref and incarnation.
  const nodes = agents.filter((agent) => agent.computerId === computer.id).slice(0, SIDEBAR_MAX_AGENTS);
  const slotKey = (agent: SidebarAgentSource, nodeId: string) => `${agent.runtimeSlot ?? ""}\u0000${nodeId}`;
  const nodeByKey = new Map(nodes.map((node) => [slotKey(node, node.nodeId), node]));
  const linked = new Map<SidebarAgentSource, ForestTerminal>();
  const linkedBy = new Map<string, SidebarAgentSource>();
  for (const node of nodes) {
    const terminal = node.terminalId ? byId.get(node.terminalId) : undefined;
    if (!terminal || linkedBy.has(terminal.id)) continue;
    if (!node.incarnation || !terminal.incarnation || node.incarnation !== terminal.incarnation) continue;
    linked.set(node, terminal);
    linkedBy.set(terminal.id, node);
  }
  const shown = (node: SidebarAgentSource) => linked.has(node) || node.live === true;
  const rawParent = (node: SidebarAgentSource): SidebarAgentSource | null => {
    if (!node.parentNodeId) return null;
    const parent = nodeByKey.get(slotKey(node, node.parentNodeId));
    if (!parent) logOnce(`missing:${computer.id}:${node.nodeId}`, "an agent's parent is not on this computer; listed at the top");
    return parent ?? null;
  };
  const inCycle = (node: SidebarAgentSource): boolean => {
    const seen = new Set<SidebarAgentSource>();
    for (let current = rawParent(node); current; current = rawParent(current)) {
      if (current === node) return true;
      if (seen.has(current) || seen.size > SIDEBAR_MAX_AGENTS) return false;
      seen.add(current);
    }
    return false;
  };
  const parentOf = new Map<SidebarAgentSource, SidebarAgentSource | null>();
  for (const node of nodes) {
    if (!shown(node)) continue;
    if (inCycle(node)) {
      logOnce(`cycle:${computer.id}:${node.nodeId}`, "agents form a parent cycle; listed at the top");
      parentOf.set(node, null);
      continue;
    }
    // The nearest shown ancestor (a parent chain entering a cycle stops at the cycle's first member).
    let parent = rawParent(node);
    const seen = new Set<SidebarAgentSource>();
    while (parent && !shown(parent) && !seen.has(parent)) { seen.add(parent); parent = rawParent(parent); }
    parentOf.set(node, parent && shown(parent) ? parent : null);
  }
  const kids = new Map<SidebarAgentSource, SidebarAgentSource[]>();
  for (const [node, parent] of parentOf) if (parent) kids.set(parent, [...(kids.get(parent) ?? []), node]);
  const inSplit = (node: SidebarAgentSource) => {
    const terminal = linked.get(node);
    return terminal ? splitOf.has(terminal.id) : false;
  };
  const nodeChildren = (node: SidebarAgentSource, depth: number): ForestItem[] => (depth >= SIDEBAR_MAX_NESTING ? [] : (kids.get(node) ?? [])
    .filter((child) => !inSplit(child))
    .map((child) => nodeItem(child, depth + 1)));
  const nodeItem = (node: SidebarAgentSource, depth: number): ForestItem => {
    const terminal = linked.get(node);
    const children = nodeChildren(node, depth);
    if (terminal && node.harness === "shell") return terminalItem(computer.id, terminal, children);
    return {
      kind: "agent", key: sidebarAgentKey(computer.id, node.nodeId), computerId: computer.id,
      title: terminal?.title ?? node.title, status: terminal?.status ?? node.status, updatedAt: terminal?.updatedAt ?? node.updatedAt,
      ...(terminal ? { terminal } : {}), anchor: terminal ?? null, node, role: parentOf.get(node) ? "subagent" : "agent", children,
      ...(!terminal && node.terminalId && byId.has(node.terminalId) ? { staleTerminal: true } : {}),
    };
  };
  const splitItem = (split: Split): ForestItem => {
    const panes = split.panes.map((pane): ForestItem => {
      const terminal = byId.get(pane.terminalId);
      const node = linkedBy.get(pane.terminalId);
      return {
        kind: "pane", key: sidebarPaneKey(computer.id, pane.terminalId, pane.paneId), computerId: computer.id, title: pane.title,
        status: terminal?.status ?? node?.status ?? "idle", updatedAt: terminal?.updatedAt,
        terminal: terminal ?? { id: pane.terminalId, title: pane.title, status: "idle" }, anchor: terminal ?? null, paneId: pane.paneId,
        ...(node ? { node } : {}), children: node ? nodeChildren(node, 1) : [],
      };
    });
    const origin = byId.get(split.source.originTerminalId) ?? panes.find((pane) => byId.has(pane.terminal!.id))?.terminal;
    const title = origin?.title ?? split.panes[0]!.title;
    const status: StudioStatusKind = panes.find((pane) => pane.status === "needs-you")?.status ?? panes.find((pane) => pane.status === "working")?.status ?? origin?.status ?? "idle";
    const openTerminal = origin ?? panes[0]!.terminal!;
    return {
      kind: "split", key: sidebarTerminalKey(computer.id, openTerminal.id), computerId: computer.id, title, status, updatedAt: origin?.updatedAt,
      terminal: openTerminal, anchor: origin ?? null, panes: panes.length, children: panes,
    };
  };

  // 3. Top items in terminal order: a terminal's owner is its split, its agent's top ancestor, or itself.
  const out: ForestItem[] = [];
  const emitted = new Set<unknown>();
  const splitItems = new Map<Split, ForestItem>();
  const emitSplit = (split: Split) => {
    if (emitted.has(split)) return;
    emitted.add(split);
    const item = splitItem(split);
    splitItems.set(split, item);
    out.push(item);
  };
  const topOf = (node: SidebarAgentSource): Split | SidebarAgentSource => {
    let current = node;
    for (let hops = 0; hops <= SIDEBAR_MAX_AGENTS; hops++) {
      const terminal = linked.get(current);
      const split = terminal ? splitOf.get(terminal.id)?.split : undefined;
      if (split) return split;
      const parent = parentOf.get(current);
      if (!parent) return current;
      current = parent;
    }
    return current;
  };
  const emitTop = (top: Split | SidebarAgentSource) => {
    if ("source" in top) { emitSplit(top); return; }
    if (emitted.has(top)) return;
    emitted.add(top);
    out.push(nodeItem(top, 0));
  };
  for (const terminal of terminals) {
    const split = splitOf.get(terminal.id)?.split;
    if (split) { emitSplit(split); continue; }
    const node = linkedBy.get(terminal.id);
    if (node && parentOf.has(node)) { emitTop(topOf(node)); continue; }
    out.push(terminalItem(computer.id, terminal));
  }
  // Agents with no listed terminal, and splits whose terminals are not listed (yet).
  for (const node of nodes) if (shown(node) && !linked.has(node) && !parentOf.get(node)) emitTop(node);
  for (const split of splits) emitSplit(split);

  // 4. Discovered Herdr terminals (read-only), unless the adopted workspaces already list them.
  for (const session of (computer.herdr?.sessions ?? []).slice(0, 16)) {
    for (const terminal of session.terminals.slice(0, 512)) {
      if (terminal.adopted && computer.herdr?.adoptedLoaded) continue;
      out.push({
        kind: "herdr", key: sidebarHerdrKey(computer.id, session.session, terminal.address), computerId: computer.id,
        title: terminal.title, status: "idle", herdr: { ...terminal, session: session.session }, anchor: null, children: [],
      });
    }
  }
  return nestNativeTerminals(out, includeSplitParents);
}

/** The project name an agent row reads after its name ("factory · matrix-os"). */
function nodeProject(item: ForestItem, projects: ReadonlyMap<string, string>): string | undefined {
  const projectId = item.terminal?.projectId;
  return projectId ? projects.get(projectId) : undefined;
}

export interface ForestRowContext {
  /** A row's projectId for row menus when it sits in no project. */
  looseProjectId: string;
  projects: ReadonlyMap<string, string>;
}

/** One forest item as a sidebar row (children are flattened by the caller). */
export function forestRow(item: ForestItem, depth: number, extra: { expanded?: boolean; lines?: readonly boolean[] }, ctx: ForestRowContext): Extract<SidebarRow, { type: "session" }> {
  const t = item.terminal;
  const base = {
    type: "session" as const, key: item.key, depth, computerId: item.computerId, projectId: t?.projectId ?? ctx.looseProjectId,
    ...(item.children.length > 0 && extra.expanded !== undefined ? { expanded: extra.expanded } : {}),
    ...(extra.lines && extra.lines.length > 0 ? { lines: extra.lines } : {}),
  };
  const session = (from: ForestTerminal, kind: TreeSession["kind"] = from.kind ?? "terminal"): TreeSession => ({
    id: from.id, title: from.title, kind, status: from.status, ...(from.updatedAt ? { updatedAt: from.updatedAt } : {}),
    ...(from.incarnation ? { incarnation: from.incarnation } : {}), ...(from.meta ? { meta: from.meta } : {}), ...(from.ref ? { ref: from.ref } : {}),
    ...(from.agent ? { agent: from.agent } : {}), ...(from.process ? { process: from.process } : {}),
    ...(from.agentSessionTitle ? { agentSessionTitle: from.agentSessionTitle } : {}),
    ...(from.currentAction ? { currentAction: from.currentAction } : {}), ...(from.git ? { git: from.git } : {}),
  });
  switch (item.kind) {
    case "agent": {
      const node = item.node!;
      const project = item.role === "agent" ? nodeProject(item, ctx.projects) : undefined;
      const decoration = {
        nodeId: node.nodeId, role: item.role ?? "agent", name: item.title, ...(project ? { project } : {}), harness: node.harness ?? null,
        ...(node.runtimeSlot ? { runtimeSlot: node.runtimeSlot } : {}),
      };
      if (t) return { ...base, session: { ...session(t, "agent"), agent: t.agent ?? node.harness ?? null }, terminalKey: sidebarTerminalKey(item.computerId, t.id), node: decoration };
      // WS-4: a terminal the (possibly partial) list does not hold still opens by its ref on the agent's computer; the
      // host's lookup reports a stale or missing pane. A tab listed for another program stays inert (it is not this one).
      if (node.terminalId && !item.staleTerminal) {
        return {
          ...base, terminalKey: sidebarTerminalKey(item.computerId, node.terminalId), node: decoration,
          session: {
            id: node.terminalId, title: item.title, kind: "agent", status: node.status, agent: node.harness ?? null,
            ...(node.incarnation ? { incarnation: node.incarnation } : {}), ...(node.meta ? { meta: node.meta } : {}), ...(node.git ? { git: node.git } : {}),
          },
        };
      }
      return {
        ...base, inert: true, node: decoration,
        session: { id: node.nodeId, title: item.title, kind: "agent", status: node.status, ...(node.meta ? { meta: node.meta } : {}), agent: node.harness ?? null },
      };
    }
    case "tab":
      return { ...base, session: session(t!), inert: true };
    case "split":
      return { ...base, session: session(t!), split: { panes: item.panes ?? item.children.length } };
    case "pane": {
      const node = item.node;
      return {
        ...base, session: session(t!),
        pane: { paneId: item.paneId!, ...(node ? { agentLink: { nodeId: node.nodeId, name: node.title, agent: t?.agent ?? node.harness ?? null } } : {}) },
      };
    }
    case "herdr": {
      const h = item.herdr!;
      return {
        ...base, projectId: ctx.looseProjectId, inert: true,
        session: { id: `herdr:${h.session}:${h.address}`, title: h.title, kind: "terminal", status: "idle", ...(h.agent ? { agent: h.agent } : {}), ...(h.process ? { process: h.process } : {}) },
      };
    }
    default:
      return { ...base, session: session(t!) };
  }
}

/** Keeps items whose title matches, or that hold a match (with only the matching children). */
export function filterForest(item: ForestItem, filter: string): ForestItem | null {
  if (!filter || item.title.toLowerCase().includes(filter)) return item;
  const children = item.children.flatMap((child) => filterForest(child, filter) ?? []);
  return children.length > 0 ? { ...item, children } : null;
}

/**
 * Pushes an item and, when expanded, its children (depth + 1, with tree guides). Returns false once the row cap is hit.
 * `collapsed` holds collapsed keys; a search expands everything.
 */
function* descendants(item: ForestItem): Generator<{ status: StudioStatusKind; pr?: SidebarPrFact | null }> {
  for (const child of item.children) {
    yield { status: child.status, pr: child.node?.pr ?? child.terminal?.pr ?? null };
    yield* descendants(child);
  }
}

export function pushForest(
  push: (row: SidebarRow) => boolean,
  item: ForestItem,
  depth: number,
  options: { collapsed: Readonly<Record<string, boolean>>; filtering: boolean; row: ForestRowContext },
  ancestors: readonly boolean[] = [],
): boolean {
  const expanded = item.children.length > 0 ? !options.collapsed[item.key] || options.filtering : undefined;
  const lines = ancestors.length > 0 ? [...ancestors.slice(0, -1), true] : undefined;
  const row = forestRow(item, depth, { ...(expanded !== undefined ? { expanded } : {}), ...(lines ? { lines } : {}) }, options.row);
  // ui-review: a collapsed agent/split names what it hides in its accessible name (no visible badge).
  const rollup = expanded === false ? sidebarRollup(descendants(item)) : undefined;
  if (!push(rollup ? { ...row, rollup } : row)) return false;
  if (!expanded) return true;
  const last = item.children.length - 1;
  for (const [index, child] of item.children.entries()) {
    if (!pushForest(push, child, depth + 1, options, [...ancestors, index < last])) return false;
  }
  return true;
}
