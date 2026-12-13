import type { StudioSpace, StudioTabRef } from "@matrix-os/contracts/studio";
import type { StudioComputerIconKind, StudioStatusKind } from "../icon-map.js";
import type { MachineConnection } from "../primitives/primitive-model.js";
import type { SidebarGitProvenance } from "./sidebar-pr-facts.js";
import type { SidebarStatusShelf } from "./sidebar-shelves.js";

/** The sidebar model caps here and shows "Showing 10,000 · refine search" (spec 2781 §9). */
export const SIDEBAR_ROW_CAP = 10_000;

export interface SidebarCurrentAction {
  text: string;
  state: "working" | "blocked";
}

export interface SessionDetails {
  updatedAt?: string | null;
  agent?: string | null;
  accountLabel?: string;
  activeMs?: number;
  totalTokens?: number;
}
export interface TreeSession extends SessionDetails {
  incarnation?: string;
  id: string;
  title: string;
  kind: "terminal" | "chat" | "agent";
  status: StudioStatusKind;
  /** "2m", "Needs you", "exit 1". */
  meta?: string;
  ref?: StudioTabRef;
  /** Live process (Figma 95.14): the agent running in it (its logo shows) and the foreground program ("zsh", "bun"). */
  agent?: string | null;
  process?: string | null;
  agentSessionTitle?: string | null;
  currentAction?: SidebarCurrentAction | null;
  git?: SidebarGitProvenance | null;
}

export interface TreeWorkspace { id: string; name: string; sessions: readonly TreeSession[] }

export interface TreeProject {
  id: string;
  name: string;
  /** Branch or checkout label shown as meta ("main"). */
  meta?: string;
  /** The unscoped terminals group ("Terminals"), not a project: it shows the terminal glyph, not a letter. */
  loose?: boolean;
  /** Sessions in the main checkout. */
  sessions: readonly TreeSession[];
  /** Worktrees (17.4); omitted when a project has only its main checkout. */
  workspaces?: readonly TreeWorkspace[];
}

export interface TreeComputer {
  id: string;
  label: string;
  kind: StudioComputerIconKind;
  connection: MachineConnection;
  /** "local", "ssh", "retry 3", "3d ago" when not counting running sessions. */
  meta?: string;
  stale?: boolean;
  /** The machine's own name (hostname, platform label), published to the identity store, which names the computer. */
  deviceName?: string;
  projects: readonly TreeProject[];
}

export interface TreeChat extends SessionDetails { computerId?: string; projectId?: string | null; id: string; title: string; status: StudioStatusKind; meta?: string; ref?: StudioTabRef; currentAction?: SidebarCurrentAction | null; git?: SidebarGitProvenance | null }

/** Where a space comes from (sidebar option A): a user space, an adopted Herdr space or a repo-bound project. */
export type SidebarSpaceColor = NonNullable<StudioSpace["color"]>;
export type SidebarSpaceKind = "user" | "herdr" | "project";

/**
 * Group heads (slice 1b lenses, Figma 97.2): a lens group (space, project, computer-less Chats, status, folder,
 * Unsorted), a status shelf inside a group (Then by: Status), a worktree inside a project, and the read-only Herdr
 * session › space › tab groups.
 */
export type SidebarGroupKind = "workspace" | "space" | "project" | "status" | "folder" | "chats" | "unsorted" | "shelf" | "older" | "worktree" | "herdr" | "herdr-space" | "herdr-tab";


/** What a group header's ↗ opens as a scoped page (slice 5), or a pinned scope row points at. */
export type SidebarScopeKind = "space" | "project" | "computer" | "status" | "folder" | "unsorted" | "chats";
export interface SidebarScope { kind: SidebarScopeKind; id: string; computerId?: string }
/** The scope a "N chats · Show all" row opens the Chats page for. */
export interface SidebarChatScope { scopeKind: SidebarScopeKind; scopeId: string }

/** Row decorations from the span rules (requests/sidebar-model-proposal.md "Rules for things that span"). */
export interface SidebarSpanDecoration {
  /** The computer's label, only when the row's group spans 2+ computers. */
  computerChip?: string;
  /** In the Space lens: how many other spaces also hold the item ("+N"). */
  extraSpaces?: number;
  /** In the Computer lens: a swarm worker under its own computer links back to its coordinator ("↳ factory"). */
  linkTo?: { label: string; key: string };
  /** Failed rows sit in Needs you with a red mark. */
  failed?: true;
  /** The item's computer is offline: the row is dimmed. */
  offline?: true;
  /** An open PR (the Review shelf): the row's status mark is the pull-request glyph (Figma 97.2). */
  review?: true;
  /** Older completion is settled and does not show the unread dot. */
  settled?: true;
}

/**
 * Slice 3 (ui-review): what a collapsed group, computer or agent row hides, for its accessible name only ("1 needs
 * you, 3 working"); no visible badge (14:3x). Absent when the row is open or hides nothing.
 */
export interface SidebarRollupDecoration { rollup?: string }

/** Sidebar option A slice 2: a WS-4 agent node shown as a row (Figma 95.1 `3566:282258`). */
export interface SidebarNodeDecoration {
  nodeId: string;
  /** A root agent reads "name · project"; a subagent "name subagent". */
  role: "agent" | "subagent";
  name: string;
  project?: string;
  harness?: string | null;
  /** The runtime slot whose inventory listed it, so a host opens its terminal on the agent's own computer (D63). */
  runtimeSlot?: string;
}

/**
 * Where an agent row's terminal lives (WS-4 node: `workspaceId:tabId` on its runtime slot), for hosts that open it on
 * another computer through D63. Null for any other row, or an agent with no runtime slot or no canonical terminal ref.
 */
export function agentRowTerminalTarget(row: SidebarRow): { workspaceId: string; tabId: string; runtimeSlot: string } | null {
  if (row.type !== "session" || row.inert || !row.node?.runtimeSlot) return null;
  const [workspaceId, tabId, extra] = row.session.id.split(":");
  return workspaceId && tabId && extra === undefined ? { workspaceId, tabId, runtimeSlot: row.node.runtimeSlot } : null;
}

/** A pane of a split terminal ("gateway · 3 panes"); a pane that is an agent's terminal links to it. */
export interface SidebarPaneDecoration {
  paneId: string;
  agentLink?: { nodeId: string; name: string; agent: string | null };
}

export type SidebarRow =
  | (SidebarRollupDecoration & {
      type: "computer"; key: string; depth: 0; computer: TreeComputer; running: number; meta: string; expanded: boolean;
      /** Computer lens: the ↗ page, and an offline computer's group dimmed with its last-seen time as meta. */
      scope?: SidebarScope; dimmed?: boolean;
    })
  | { type: "project"; key: string; depth: 1; computerId: string; project: TreeProject; expanded: boolean }
  | { type: "workspace"; key: string; depth: 2; computerId: string; projectId: string; workspace: TreeWorkspace; expanded: boolean }
  | (SidebarSpanDecoration & SidebarRollupDecoration & {
      type: "session"; key: string; depth: number; computerId: string; projectId: string; session: TreeSession;
      /** An agent row stands for its terminal: the host's `t:` key for that terminal selects it. */
      terminalKey?: string;
      node?: SidebarNodeDecoration;
      /** A split terminal's row ("<name> · N panes"); its panes follow as children. */
      split?: { panes: number };
      pane?: SidebarPaneDecoration;
      /** Set when the row has children (agents, splits): the chevron toggles them. */
      expanded?: boolean;
      /** Tree guides, one per nesting level under the top item: true draws that level's vertical line. */
      lines?: readonly boolean[];
      /** Nothing to open, rename or act on (a discovered Herdr terminal, an agent whose terminal is not listed). */
      inert?: boolean;
    })
  | { type: "section"; key: string; depth: 0; label: string; count: number; section: "pinned" | "chats" }
  | (Pick<SidebarSpanDecoration, "computerChip" | "failed" | "review" | "settled"> & { type: "chat"; key: string; depth: number; chat: TreeChat; pinned: boolean })
  /** A zone (Pinned, Live): a quiet collapsible label. */
  | { type: "zone"; key: string; depth: 0; zone: "pinned" | "live"; label: string; count: number; expanded: boolean }
  | (SidebarRollupDecoration & {
      type: "group"; key: string; depth: number; group: SidebarGroupKind; label: string;
      /** Shown on shelves, zones' children and Herdr groups; lens group headers carry no count (no roll-up badge). */
      count?: number;
      collapsible: boolean; expanded: boolean; meta?: string; computerId?: string; projectId?: string;
      /** A lens group header's ↗ page. */
      scope?: SidebarScope;
      shelf?: SidebarStatusShelf;
      /** A space's 10 px square accent. */
      color?: SidebarSpaceColor;
      dimmed?: boolean;
    })
  /** A pinned scope (space, project, computer, folder) in the Pinned zone; it opens the scope's page. */
  | { type: "scope"; key: string; depth: number; scope: SidebarScope; label: string; kindLabel: string }
  /** Many chats: "Show more" / "Show less" for a shelf's chats past the preview (its key in the collapse store = open). */
  | { type: "more"; key: string; depth: number; expanded: boolean; hidden: number }
  /** Many chats: "N chats · Show all" opens the scope's Chats page. */
  | { type: "show-all"; key: string; depth: number; total: number; scope: SidebarChatScope }
  | { type: "cap"; key: string; depth: 0; shown: number };

export interface SessionTreeInput {
  computers: readonly TreeComputer[];
  /** "all" groups by computer; a computer id shows only that computer. */
  selection: "all" | string;
  /** Collapsed row keys (computer/project/workspace). */
  collapsed?: Readonly<Record<string, boolean>>;
  /** Master chats supplied by WS-5, rendered above Chats. */
  pinned?: readonly TreeChat[];
  chats?: readonly TreeChat[];
  /** Case-insensitive filter over computer, project, workspace, session and chat titles. */
  filter?: string;
  cap?: number;
}

const ACTIVE: ReadonlySet<StudioStatusKind> = new Set(["working", "needs-you"]);

export function countRunning(computer: TreeComputer): number {
  let running = 0;
  for (const project of computer.projects) {
    for (const session of project.sessions) if (ACTIVE.has(session.status)) running += 1;
    for (const workspace of project.workspaces ?? []) for (const session of workspace.sessions) if (ACTIVE.has(session.status)) running += 1;
  }
  return running;
}

/** Nothing running reads "idle", never a bare name (information scent). */
export function computerMeta(computer: TreeComputer, running = countRunning(computer)): string {
  if (computer.meta) return computer.meta;
  return running > 0 ? `${running} running` : "idle";
}

function matches(filter: string, ...values: Array<string | undefined>): boolean {
  return values.some((value) => value?.toLowerCase().includes(filter));
}

/**
 * Flattens the computers → projects → workspaces → sessions tree, then pinned and Chats, into the rows
 * the virtualized sidebar renders. Pure; the same input always yields the same rows.
 */
export function buildSessionTree(input: SessionTreeInput): SidebarRow[] {
  const cap = input.cap ?? SIDEBAR_ROW_CAP;
  const collapsed = input.collapsed ?? {};
  const filter = input.filter?.trim().toLowerCase() ?? "";
  const rows: SidebarRow[] = [];
  let capped = false;
  const push = (row: SidebarRow): boolean => {
    if (rows.length >= cap) {
      capped = true;
      return false;
    }
    rows.push(row);
    return true;
  };
  const computers = input.selection === "all" ? input.computers : input.computers.filter((c) => c.id === input.selection);
  for (const computer of computers) {
    const running = countRunning(computer);
    const computerKey = `c:${computer.id}`;
    const computerHit = !filter || matches(filter, computer.label);
    const projectRows: SidebarRow[] = [];
    for (const project of computer.projects) {
      const projectKey = `p:${computer.id}:${project.id}`;
      const projectHit = computerHit || matches(filter, project.name);
      const children: SidebarRow[] = [];
      for (const session of project.sessions) {
        if (projectHit || matches(filter, session.title)) {
          children.push({ type: "session", key: `s:${computer.id}:${session.id}`, depth: 2, computerId: computer.id, projectId: project.id, session });
        }
      }
      for (const workspace of project.workspaces ?? []) {
        const wsKey = `w:${computer.id}:${project.id}:${workspace.id}`;
        const wsHit = projectHit || matches(filter, workspace.name);
        const sessions = workspace.sessions.filter((s) => wsHit || matches(filter, s.title));
        if (!wsHit && sessions.length === 0) continue;
        const expanded = !collapsed[wsKey] || Boolean(filter);
        children.push({ type: "workspace", key: wsKey, depth: 2, computerId: computer.id, projectId: project.id, workspace, expanded });
        if (expanded) {
          for (const session of sessions) children.push({ type: "session", key: `s:${computer.id}:${session.id}`, depth: 3, computerId: computer.id, projectId: project.id, session });
        }
      }
      if (!projectHit && children.length === 0) continue;
      const expanded = !collapsed[projectKey] || Boolean(filter);
      projectRows.push({ type: "project", key: projectKey, depth: 1, computerId: computer.id, project, expanded });
      if (expanded) projectRows.push(...children);
    }
    if (!computerHit && projectRows.length === 0) continue;
    const expanded = !collapsed[computerKey] || Boolean(filter);
    if (!push({ type: "computer", key: computerKey, depth: 0, computer, running, meta: computerMeta(computer, running), expanded })) break;
    if (expanded) {
      for (const row of projectRows) if (!push(row)) break;
    }
    if (capped) break;
  }
  if (capped) rows.push({ type: "cap", key: "cap", depth: 0, shown: rows.length });
  // Pinned and Chats are docked below the tree (Figma 3b.2), so they keep their own budget: a capped
  // session tree never hides the chats.
  let docked = 0;
  const dock = (row: SidebarRow): boolean => {
    if (docked >= cap) return false;
    docked += 1;
    rows.push(row);
    return true;
  };
  const pinned = (input.pinned ?? []).filter((chat) => !filter || matches(filter, chat.title));
  const chats = (input.chats ?? []).filter((chat) => !filter || matches(filter, chat.title));
  if (pinned.length > 0 && dock({ type: "section", key: "section:pinned", depth: 0, label: "Pinned", count: pinned.length, section: "pinned" })) {
    for (const chat of pinned) if (!dock({ type: "chat", key: `pin:${chat.id}`, depth: 1, chat, pinned: true })) break;
  }
  if (dock({ type: "section", key: "section:chats", depth: 0, label: "Chats", count: chats.length, section: "chats" })) {
    for (const chat of chats) if (!dock({ type: "chat", key: `chat:${chat.id}`, depth: 1, chat, pinned: false })) break;
  }
  return rows;
}
