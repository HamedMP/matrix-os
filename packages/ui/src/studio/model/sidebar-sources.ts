import { z } from "zod/v4";
import type { StudioStatusKind } from "../icon-map.js";
import { leaves, type PaneTab } from "../../terminal-pane-tree/model.js";
import { relativeAge } from "./current-computer.js";
import type { SidebarAgentSource, SidebarHerdrDiscovered, SidebarHerdrSource, SidebarSplitSource } from "./sidebar-forest.js";
import type { SidebarTerminalSource } from "./sidebar-model.js";

/**
 * Sidebar option A slice 2: the hosts' existing data, mapped for buildSidebarModel. Pure; the host adapters do the
 * reads (WS-4 inventory store, Herdr import routes, client pane trees) and hand the results here.
 */

/** The WS-4 node fields the sidebar reads (`AgentNode` from @matrix-os/contracts/agents-orchestration satisfies it). */
export interface SidebarNodeLike {
  id: string;
  computerId: string | null;
  workspaceId: string;
  tabId: string;
  parentNodeId: string | null;
  name: string;
  harness: string | null;
  state: string;
  agentStatus: string | null;
  exitCode: number | null;
  archived: boolean;
  lastProgressAt: string;
  lastReplyAt?: string | null;
}

function nodeStatus(node: SidebarNodeLike): StudioStatusKind {
  if (node.state === "finished" || node.state === "removed") return node.exitCode === 0 || node.exitCode === null ? "done" : "failed";
  if (node.state === "failed" || node.agentStatus === "error") return "failed";
  if (node.agentStatus === "blocked") return "needs-you";
  if (node.agentStatus === "done") return "done";
  if (node.agentStatus === "working" || node.state === "starting") return "working";
  return "idle";
}

/**
 * One runtime slot's WS-4 nodes for the sidebar computer `computerId`. The physical incarnation is the last part of the
 * node id (`spawnedNodeId`: `<computer|local>:<workspaceId>:<tabId>:<incarnation>`); archived and removed nodes leave.
 */
export function sidebarAgentsFromNodes(computerId: string, runtimeSlot: string, nodes: Iterable<SidebarNodeLike>, now: number): SidebarAgentSource[] {
  const out: SidebarAgentSource[] = [];
  for (const node of nodes) {
    if (out.length >= 1_000) break;
    if (node.archived || node.state === "removed") continue;
    const prefix = `${node.computerId ?? "local"}:${node.workspaceId}:${node.tabId}:`;
    const incarnation = node.id.startsWith(prefix) ? node.id.slice(prefix.length) : null;
    const status = nodeStatus(node);
    const meta = status === "needs-you" ? "Needs you" : status === "failed" ? "Failed" : relativeAge(node.lastProgressAt, now);
    out.push({
      computerId, runtimeSlot, nodeId: node.id, parentNodeId: node.parentNodeId, title: node.name, status,
      terminalId: `${node.workspaceId}:${node.tabId}`, incarnation: incarnation || null, harness: node.harness,
      live: node.state === "live" || node.state === "starting", updatedAt: node.lastProgressAt,
      // A node that sends lastReplyAt (null: no reply yet) replaces the activity heuristic; one that does not keeps it.
      ...(node.lastReplyAt !== undefined ? { lifecycle: { lastReplyAt: node.lastReplyAt } } : {}), ...(meta ? { meta } : {}),
    });
  }
  return out;
}

// Read leniently: a newer gateway may add fields; a malformed session, terminal or workspace is skipped, never fatal.
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const Group = z.object({ id: Id, name: z.string().max(120).nullable() }).nullable().catch(null);
const DiscoveredTerminal = z.object({
  address: z.string().regex(/^t[0-9a-z]{1,10}$/),
  name: z.string().max(120).nullable().catch(null),
  title: z.string().max(120).nullable().catch(null),
  space: Group,
  tab: Group,
  cwd: z.string().max(1_024).nullable().catch(null),
  adopted: z.boolean().catch(false),
  facts: z.object({ foreground: z.object({ name: z.string().max(64), agent: z.string().max(32).nullable().optional() }).nullable().optional() }).catch({}),
});
const DiscoveredSession = z.object({ session: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/), terminals: z.array(z.unknown()).max(512) });
const DiscoveredBody = z.object({ sessions: z.array(z.unknown()).max(16) });
const AdoptedTab = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(512),
  status: z.string().max(32),
  incarnation: z.string().regex(/^ti_[a-f0-9]{32}$/).optional().catch(undefined),
  updatedAt: z.string().max(64).optional().catch(undefined),
  cwd: z.string().max(1_024).optional().catch(undefined),
  herdrTab: z.object({ id: Id, name: z.string().max(120).nullable() }).optional().catch(undefined),
});
const AdoptedWorkspace = z.object({
  id: z.string().min(1).max(128),
  scope: z.literal("herdr"),
  herdrSession: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
  herdrSpace: z.object({ id: Id, name: z.string().max(120).nullable() }),
  tabs: z.array(z.unknown()).max(10_000),
});
const WorkspacesBody = z.object({ workspaces: z.array(z.unknown()).max(1_000) });

export interface SidebarHerdrInventory {
  /** Discovered sessions, or null when the gateway has no Herdr import (404) or the body was unreadable. */
  herdr: SidebarHerdrSource | null;
  /** Adopted Herdr terminals (`scopes=herdr` workspaces), ordinary openable terminals with their Herdr labels. */
  terminals: SidebarTerminalSource[];
}

/**
 * `GET /api/terminal/herdr-import` and `GET /api/terminal/workspaces?scopes=herdr` bodies → the computer's Herdr
 * inventory. `null` for either means it was unavailable (404 until MATRIX_HERDR_IMPORT=1): no Herdr group, no error.
 */
export function parseSidebarHerdr(discovered: unknown, adopted: unknown): SidebarHerdrInventory {
  const terminals: SidebarTerminalSource[] = [];
  const workspaces = adopted === null || adopted === undefined ? null : WorkspacesBody.safeParse(adopted);
  for (const raw of workspaces?.success ? workspaces.data.workspaces : []) {
    const workspace = AdoptedWorkspace.safeParse(raw);
    if (!workspace.success) continue;
    for (const rawTab of workspace.data.tabs) {
      const tab = AdoptedTab.safeParse(rawTab);
      if (!tab.success) continue;
      const status: StudioStatusKind = tab.data.status === "exited" ? "done" : tab.data.status === "failed" ? "failed" : "idle";
      terminals.push({
        id: `${workspace.data.id}:${tab.data.id}`, title: tab.data.name, status,
        herdrSession: workspace.data.herdrSession, herdrSpaceId: workspace.data.herdrSpace.id, herdrSpace: workspace.data.herdrSpace.name,
        herdrTabId: tab.data.herdrTab?.id ?? null, herdrTab: tab.data.herdrTab?.name ?? null,
        ...(tab.data.incarnation ? { incarnation: tab.data.incarnation } : {}), ...(tab.data.updatedAt ? { updatedAt: tab.data.updatedAt } : {}),
        ...(tab.data.cwd !== undefined ? { cwd: tab.data.cwd } : {}),
      });
    }
  }
  const body = discovered === null || discovered === undefined ? null : DiscoveredBody.safeParse(discovered);
  if (!body?.success) return { herdr: null, terminals };
  const sessions: Array<{ session: string; terminals: SidebarHerdrDiscovered[] }> = [];
  for (const rawSession of body.data.sessions) {
    const session = DiscoveredSession.safeParse(rawSession);
    if (!session.success) continue;
    const list: SidebarHerdrDiscovered[] = [];
    for (const rawTerminal of session.data.terminals) {
      const terminal = DiscoveredTerminal.safeParse(rawTerminal);
      if (!terminal.success) continue;
      const t = terminal.data;
      const foreground = t.facts.foreground ?? null;
      list.push({
        address: t.address, title: t.name || t.title || foreground?.name || t.address,
        spaceId: t.space?.id ?? null, spaceName: t.space?.name ?? null, tabId: t.tab?.id ?? null, tabName: t.tab?.name ?? null,
        adopted: t.adopted, agent: foreground?.agent ?? null, process: foreground?.name ?? null, cwd: t.cwd,
      });
    }
    sessions.push({ session: session.data.session, terminals: list });
  }
  return { herdr: { sessions, adoptedLoaded: workspaces?.success === true }, terminals };
}

/** Electron `studio-pane-trees`: each Studio tab with two or more panes is a split of the terminal it opened with. */
export function sidebarSplitsFromPaneTabs(trees: Readonly<Record<string, { origin: string; tab: PaneTab }>>): SidebarSplitSource[] {
  const splits: SidebarSplitSource[] = [];
  for (const [id, tree] of Object.entries(trees)) {
    const panes = leaves(tree.tab.root).filter((leaf) => leaf.terminal && leaf.terminal !== "pending");
    if (panes.length < 2) continue;
    splits.push({ id, originTerminalId: tree.origin, panes: panes.map((leaf) => ({ paneId: leaf.id, terminalId: leaf.terminal })) });
    if (splits.length >= 64) break;
  }
  return splits;
}
