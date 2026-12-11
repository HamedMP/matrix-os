import type { StudioSpace, StudioSpaceComputer } from "@matrix-os/contracts/studio";
import type { AttentionItemRef, AttentionSettleReason, StudioTabRef } from "@matrix-os/contracts/studio";
import type { StudioComputerIconKind, StudioStatusKind } from "../icon-map.js";
import type { MachineConnection } from "../primitives/primitive-model.js";
import type { ComputerColor } from "../computers/computer-identity.js";
import { sidebarPinnedItemKeys, sidebarPinnedScopes, sidebarZones, type SidebarModelConfig, type SidebarPinnedScope } from "./sidebar-config.js";
import { SIDEBAR_ROW_CAP, type SidebarRow, type TreeChat, type TreeComputer, type TreeSession } from "./session-tree.js";
import { sessionMeta, sessionStatus, sessionTitle, type CurrentComputerInput } from "./current-computer.js";
import { computerForest, type ForestItem, type ForestTerminal, type SidebarAgentSource, type SidebarHerdrSource, type SidebarSplitSource } from "./sidebar-forest.js";
import {
  builder, filterItem, isShelved, isStaleChat, itemAttention, itemComputers, itemLifecycle, matches, pushHerdrGroups, pushItem, type Builder, type Ctx, type Item,
} from "./sidebar-items.js";
import { lensGroups, pushGroup, sidebarFolderLabel } from "./sidebar-lens.js";
import { projectHomeFolders, sidebarLiveFolder } from "./sidebar-live-folder.js";
import { workspacePresentation } from "./sidebar-workspace.js";
import { primarySpaceItems } from "./sidebar-space-trees.js";
import type { SidebarLifecycleFacts, SidebarPrFact } from "./sidebar-shelves.js";

/**
 * Sidebar slice 1b (requests/sidebar-option-a.md "MODEL v2: Hamed 14:3x"; Figma 97.2 `3608:2`, many chats 97.7):
 * `buildSidebarModel(config, sources, state)` turns the owner's sidebar config and the hosts' data into ONE list of
 * two zones, the rows both hosts render. Pure: the same input always yields the same rows.
 *
 * - Pinned: pinned scopes (space, project, computer, folder) and pinned items, in pin order.
 * - Live: every terminal, agent and chat, grouped by the lens (sidebar-lens.ts), with Then by: Status shelves.
 * Each item appears once. The Idle Nd+ zone is retired (t14m): idle items stay on their group's Idle shelf; done items
 * idle past `idleShelfDays` (or with a merged PR) settle via `effectiveAttention` and leave Live. Idle/Done chats older
 * than 7 days leave the sidebar (they stay on the Chats page).
 *
 * Span rules: a computer chip on rows only when their group spans 2+ computers (chats have no computer and no chip);
 * a swarm whose workers run on other computers stays nested under its coordinator, except in the Computer lens where
 * each worker sits under its own computer with `linkTo` back to the coordinator; an offline computer's rows are dimmed.
 * Slice 2's nesting (agents › subagents › terminals, split › panes, read-only Herdr) is kept in every lens.
 */

export { sidebarTerminalKey } from "./sidebar-forest.js";
export { sidebarFolderLabel } from "./sidebar-lens.js";
export { SIDEBAR_CHAT_EXPANDED, SIDEBAR_CHAT_PREVIEW, SIDEBAR_CHAT_RECENT_DAYS } from "./sidebar-items.js";
export const sidebarChatKey = (chatId: string) => `chat:${chatId}`;
export const sidebarComputerKey = (computerId: string) => `c:${computerId}`;

/** Bounds on chats read per build (the hosts already page; this only stops a runaway list). */
const MAX_CHATS = 5_000;

export interface SidebarTerminalSource extends Pick<ForestTerminal, "workspaceTab" | "agentSessionTitle" | "foregroundAgent" | "currentAction" | "git" | "spaceExclusions"> {
  /** Canonical `workspaceId:tabId` (Electron This Mac/SSH: the local address). */
  id: string;
  title: string;
  status: StudioStatusKind;
  meta?: string;
  kind?: TreeSession["kind"];
  incarnation?: string;
  /** Native core creation time, required for durable Space membership. */
  createdAtMs?: number;
  ref?: StudioTabRef;
  projectId?: string | null;
  /** Launch folder (relative to home; "" is home; null or absent is unknown). Kept for recovery and as the fallback. */
  cwd?: string | null;
  /** Repository identity attested at launch for this exact hosted incarnation. */
  launchRepoKey?: string;
  /**
   * Where it is now (WS-1 live cwd), already matched by the host (incarnation on gateways, native address on This
   * Computer); null or absent = unknown. Folder grouping and folder names prefer it; display only.
   */
  currentFolder?: string | null;
  /** Its pull request, when known (an open one puts it on Review). No source sends it yet. */
  pr?: SidebarPrFact | null;
  /** Snooze and settle facts (Inbox); no source sends them yet. */
  lifecycle?: SidebarLifecycleFacts | null;
  updatedAt?: string | null;
  /**
   * When its agent last replied (ISO), from presence (`terminalAgentReplyAt`); null: presence says no reply yet. Absent:
   * no presence, so attention falls back to its activity while its status reads as a reply.
   */
  lastReplyAt?: string | null;
  /** WS-1: the program's exit code once it ended (null: ended without one); a failed one reads "Exited with code N". */
  exitCode?: number | null;
  pinned?: boolean;
  /** The agent running in it (presence first): its logo shows on the row (Figma 95.14). */
  agent?: string | null;
  /** The foreground program ("zsh", "bun"), shown grey after the name. */
  process?: string | null;
  /** Native parent address, matched to a live terminal's exact id on this computer. */
  parentTerminalId?: string | null;
  /** Adopted Herdr terminals (phase 3b, `scopes=herdr`): the session, native space and tab; null when not adopted. */
  herdrSession?: string | null;
  herdrSpaceId?: string | null;
  herdrSpace?: string | null;
  herdrTabId?: string | null;
  herdrTab?: string | null;
  /** Manual user-space assignment (WS-1 `terminal.tabs.moveToSpace`); null until that contract lands. */
  spaceId?: string | null;
  /** Every user space holding it (WS-1 multi-membership, not yet sent); wins over `spaceId`. */
  spaceIds?: readonly string[] | null;
  /** The checkout (worktree) it runs in; absent is the project's main checkout. */
  checkout?: string | null;
}

export interface SidebarProjectSource {
  id: string; name: string; branch?: string; repo?: string;
  /** Its root folder on this computer (home-relative, "" = home), when known: the Project lens groups folders under it. */
  folder?: string | null;
}
export interface SidebarUserSpaceSource { id: string; name: string; color?: ComputerColor; repo?: string }

export interface SidebarComputerSource {
  id: string;
  label: string;
  kind: StudioComputerIconKind;
  connection: MachineConnection;
  /** The device's own name (hostname, "Main computer", the platform or SSH name); `label` stands in when absent. */
  deviceName?: string;
  /** The id a themed default name is picked from; the Studio computer `id` when absent. */
  machineId?: string;
  /** Set by `applyComputerNames`: the smart default name, so typing it back in a rename clears the owner's name. */
  defaultLabel?: string;
  meta?: string;
  stale?: boolean;
  /** When an offline computer was last seen (ISO); its Computer lens group shows it. No host sends it yet. */
  lastSeen?: string | null;
  projects: readonly SidebarProjectSource[];
  terminals: readonly SidebarTerminalSource[];
  /** User-created spaces (WS-1 `terminal.spaces.list`); empty until that lands. */
  spaces?: readonly SidebarUserSpaceSource[];
  /** Studio terminal tabs the user split (client pane trees). */
  splits?: readonly SidebarSplitSource[];
  /** Discovered Herdr sessions (read-only); null or absent when the gateway has no Herdr import (404). */
  herdr?: SidebarHerdrSource | null;
}

export interface SidebarChatSource extends TreeChat {
  spaceIds?: readonly string[] | null;
  /** The computer it ran on, if any; chats have no computer in the Computer lens (their own Chats group). */
  computerId?: string;
  projectId?: string | null;
  updatedAt?: string | null;
  /** A delegated or sub chat's parent (agent node or chat). No chat source sends it yet, so nothing nests. */
  parentId?: string | null;
  pr?: SidebarPrFact | null;
  /**
   * When the agent last replied (ISO), from the chat's navigation record (`lastReplyAt`), for attention's until-reply
   * snooze. Null: the gateway says it has not replied yet. Absent: an older gateway that does not send it.
   */
  lastReplyAt?: string | null;
  /**
   * The latest run's failure line (Inbox red subline, Figma 97.9), from the chat's navigation record (`lastFailure`)
   * through `chatNavigationFailureReason`: reviewed app copy only. Absent when the latest run did not fail.
   */
  failureReason?: string;
  /** Snooze and settle facts (Inbox); WS-5 does not send them yet. */
  lifecycle?: SidebarLifecycleFacts | null;
}

export type { SidebarAgentSource, SidebarHerdrSource, SidebarSplitSource, SidebarWorkspaceTab } from "./sidebar-forest.js";

export interface SidebarOwnerSpaces {
  spaces: readonly StudioSpace[];
  /** A verified mapping from this host's sidebar IDs to the persisted computer identities. */
  computers: Readonly<Record<string, StudioSpaceComputer>>;
}

export interface SidebarSources {
  computers: readonly SidebarComputerSource[];
  chats?: readonly SidebarChatSource[];
  ownerSpaces?: SidebarOwnerSpaces;
  /** WS-4 inventory nodes of every computer (`sidebarAgentsFromNodes`). */
  agents?: readonly SidebarAgentSource[];
  now: number;
}

export interface SidebarModelState {
  collapsed?: Readonly<Record<string, boolean>>;
  filter?: string;
  cap?: number;
}

/** A settle effectiveAttention derived (idle past idleShelfDays, merged PR) that the host should store. */
export interface SidebarSettleRequest { item: AttentionItemRef; reason: AttentionSettleReason; activityAt?: string }

export interface SidebarModel {
  /** One list: Pinned, then Live (grouped by the lens). */
  rows: SidebarRow[];
  /** Derived settles not stored yet (empty without attention refs). */
  settles: SidebarSettleRequest[];
}

function nodeItems(computer: SidebarComputerSource, agents: readonly SidebarAgentSource[], workspace: boolean): Item[] {
  const forest = computerForest(computer, agents, workspace);
  return (workspace ? forest.map(workspacePresentation) : forest).map((node) => ({ kind: "node", key: node.key, computer, node, title: node.title, status: node.status, updatedAt: node.updatedAt }));
}

function chatItem(chat: SidebarChatSource): Item {
  return { kind: "chat", key: sidebarChatKey(chat.id), chat, title: chat.title, status: chat.status, updatedAt: chat.updatedAt };
}

/**
 * A swarm across computers: an agent whose parent node runs on another computer joins its parent's subtree (as a
 * subagent), or, in the Computer lens, stays at the top of its own computer with a link to the coordinator. Parent
 * cycles across computers keep the first item processed at the top.
 */
function adoptAcrossComputers(items: readonly Item[], link: boolean): Item[] {
  const byNode = new Map<string, { item: ForestItem; top: Item }>();
  for (const top of items) {
    if (top.kind !== "node") continue;
    const walk = (node: ForestItem) => {
      if (node.node && !byNode.has(node.node.nodeId)) byNode.set(node.node.nodeId, { item: node, top });
      node.children.forEach(walk);
    };
    walk(top.node);
  }
  const adopt = new Map<Item, { item: ForestItem; top: Item }>();
  for (const top of items) {
    const parentId = top.kind === "node" ? top.node.node?.parentNodeId : null;
    if (!parentId || top.kind !== "node") continue;
    const parent = byNode.get(parentId);
    if (!parent || parent.top === top || parent.item.computerId === top.node.computerId) continue;
    adopt.set(top, parent);
  }
  for (const child of [...adopt.keys()]) {
    const seen = new Set<Item>();
    for (let current = adopt.get(child)?.top; current && !seen.has(current); current = adopt.get(current)?.top) {
      if (current === child) { adopt.delete(child); break; }
      seen.add(current);
    }
  }
  if (adopt.size === 0) return [...items];
  const rootOf = (item: Item): Item => {
    let current = item;
    const seen = new Set<Item>();
    while (adopt.has(current) && !seen.has(current)) { seen.add(current); current = adopt.get(current)!.top; }
    return current;
  };
  if (link) {
    return items.map((item) => {
      if (!adopt.has(item) || item.kind !== "node") return item;
      const root = rootOf(item);
      return { ...item, node: { ...item.node, role: "subagent" as const }, linkTo: { label: root.title, key: root.key } };
    });
  }
  for (const [child, parent] of adopt) {
    if (child.kind !== "node") continue;
    child.node.role = "subagent";
    parent.item.children.push(child.node);
  }
  return items.filter((item) => !adopt.has(item));
}

const isOffline = (computer: SidebarComputerSource) => computer.connection === "offline" || computer.connection === "unavailable";

const SPACE_ID = /(?:user|proj|herdr):.+$/;

/** A pinned scope as a Pinned row, or null when it no longer resolves (a removed computer or project). */
function scopeRow(sources: SidebarSources, pin: SidebarPinnedScope): SidebarRow | null {
  const key = `pin:${pin.kind}:${pin.id}`;
  switch (pin.kind) {
    case "computer": {
      const computer = sources.computers.find((entry) => entry.id === pin.id);
      return computer ? { type: "scope", key, depth: 1, scope: { kind: "computer", id: computer.id }, label: computer.label, kindLabel: "computer" } : null;
    }
    case "project": {
      const lower = pin.id.toLowerCase();
      const project = sources.computers.flatMap((computer) => computer.projects).find((entry) => entry.id === pin.id || entry.name.toLowerCase() === lower);
      return project ? { type: "scope", key, depth: 1, scope: { kind: "project", id: project.id }, label: project.name, kindLabel: "project" } : null;
    }
    case "folder":
      return { type: "scope", key, depth: 1, scope: { kind: "folder", id: pin.id }, label: sidebarFolderLabel(pin.id), kindLabel: "folder" };
    default: {
      const id = sidebarSpaceId(pin.id);
      return { type: "scope", key, depth: 1, scope: { kind: "space", id }, label: sidebarSpaceLabel(sources, id), kindLabel: "space" };
    }
  }
}

/** A space id (`user:…`, `proj:…`, `herdr:…`) from itself or a slice 1 space key (`sp:<computer>:<space id>`). */
export function sidebarSpaceId(value: string): string {
  return SPACE_ID.exec(value)?.[0] ?? value;
}

/** A space's name: the user space's or project's name, a Herdr space's own id part, else the id. */
export function sidebarSpaceLabel(sources: SidebarSources, id: string): string {
  const [kind, ...rest] = id.split(":");
  const value = rest.join(":");
  if (kind === "user") return sources.ownerSpaces?.spaces.find((space) => space.id === value)?.name
    ?? sources.computers.flatMap((computer) => computer.spaces ?? []).find((space) => space.id === value)?.name ?? value;
  if (kind === "proj") return sources.computers.flatMap((computer) => computer.projects).find((project) => project.id === value || project.name.toLowerCase() === value.toLowerCase())?.name ?? value;
  if (kind === "herdr") return rest.at(-1) ?? id;
  return id;
}

/** Renders a zone's body into its own builder, so an empty zone gets no header. */
function zoneBody(cap: number, render: (inner: Builder) => void): Builder {
  const inner = builder(Math.max(0, cap));
  render(inner);
  return inner;
}

const spans = (items: readonly Item[]) => {
  const computers = new Set<string>();
  for (const item of items) itemComputers(item, computers);
  return computers.size >= 2;
};

/**
 * The build context and every item (agents, terminals, chats) the sidebar places, before zones and lenses. The scope
 * pages (space 97.3, computer 97.5) read the same items through it, so a page and its sidebar group never disagree.
 */
export function sidebarItems(config: SidebarModelConfig, sources: SidebarSources, state: SidebarModelState = {}): { ctx: Ctx; nodes: Item[]; chats: Item[] } {
  const ctx: Ctx = {
    config, now: sources.now, filter: state.filter?.trim().toLowerCase() ?? "", collapsed: state.collapsed ?? {}, projectNames: new Map(),
    labels: new Map(sources.computers.map((computer) => [computer.id, computer.label])),
    offline: new Set(sources.computers.filter(isOffline).map((computer) => computer.id)),
    shelves: new Map(),
    attention: new Map(),
  };
  const workspace = config.groupBy === "workspace";
  const nodes = adoptAcrossComputers(sources.computers.flatMap((computer) => nodeItems(computer, sources.agents ?? [], workspace)), config.groupBy === "computer" || workspace);
  const chats = (sources.chats ?? []).slice(0, MAX_CHATS).map(chatItem);
  return { ctx, nodes, chats };
}

export function buildSidebarModel(config: SidebarModelConfig, sources: SidebarSources, state: SidebarModelState = {}): SidebarModel {
  const { ctx, nodes, chats } = sidebarItems(config, sources, state);
  const cap = state.cap ?? SIDEBAR_ROW_CAP;
  const pinned = new Set(sidebarPinnedItemKeys(config));
  const allItems = [...nodes, ...chats];
  const everything = config.groupBy === "workspace" || config.groupBy === "space"
    ? primarySpaceItems(sources, allItems, (item) => !pinned.has(item.key) && !isShelved(ctx, item)) : allItems;
  const byKey = new Map(everything.map((item) => [item.key, item]));
  const pinKeys = [...pinned].filter((key) => byKey.has(key));
  // Archived, snoozed and settled items (visit, idleShelfDays, merged PR) leave Live; idle items stay on their Idle shelf.
  const live = everything.filter((item) => !pinned.has(item.key) && !isStaleChat(ctx, item) && !isShelved(ctx, item));
  const settles = derivedSettles(ctx, everything);

  const b = builder(cap);
  let capped = false;
  const emit = (zone: "pinned" | "live", label: string, count: number, collapsedByDefault: boolean, inner: Builder) => {
    if (inner.rows.length === 0 || capped) return;
    const key = `z:${zone}`;
    const expanded = ctx.filter ? true : collapsedByDefault ? Boolean(ctx.collapsed[key]) : !ctx.collapsed[key];
    if (!b.push({ type: "zone", key, depth: 0, zone, label, count, expanded })) { capped = true; return; }
    if (expanded) for (const row of inner.rows) if (!b.push(row)) { capped = true; return; }
    if (expanded && inner.capped()) capped = true;
  };

  for (const { zone, collapsed } of sidebarZones(config)) {
    if (capped) break;
    if (zone === "pinned") {
      const items = pinKeys.flatMap((key) => filterItem(ctx, byKey.get(key)!) ?? []);
      const ownerPins = (sources.ownerSpaces?.spaces ?? []).filter((space) => space.pinned)
        .map((space) => ({ kind: "space" as const, id: `user:${space.id}` }));
      const ownerIds = new Set(sources.ownerSpaces?.spaces.map((space) => `user:${space.id}`));
      const saved = sidebarPinnedScopes(config).filter((pin) => pin.kind !== "space" || !ownerIds.has(sidebarSpaceId(pin.id)));
      const scopes = [...ownerPins, ...saved].flatMap((pin) => scopeRow(sources, pin) ?? [])
        .filter((row) => !ctx.filter || (row.type === "scope" && matches(ctx.filter, row.label)));
      const chips = spans(items);
      const inner = zoneBody(cap - b.rows.length - 1, (z) => {
        for (const row of scopes) if (!z.push(row)) return;
        for (const item of items) if (!pushItem(ctx, z, item, 1, { chips })) return;
      });
      emit("pinned", "Pinned", scopes.length + items.length, collapsed, inner);
    } else {
      const lens = lensGroups(ctx, sources, live, chats);
      const inner = zoneBody(cap - b.rows.length - 1, (z) => {
        for (const group of lens.groups) if (!pushGroup(ctx, z, group)) return;
        for (const computer of sources.computers) {
          const own = lens.herdr.filter((item) => item.kind === "node" && item.computer.id === computer.id);
          if (own.length > 0 && !pushHerdrGroups(ctx, z, computer, own, 0, sources.computers.length > 1 ? computer.label : undefined)) return;
        }
        if (lens.unsorted) pushGroup(ctx, z, lens.unsorted);
      });
      emit("live", "Live", live.length, collapsed, inner);
    }
  }
  if (capped || b.capped()) b.rows.push({ type: "cap", key: "cap", depth: 0, shown: b.rows.length });
  return { rows: b.rows, settles };
}

/** Bounds the derived settles reported per build (the host persists them a batch at a time). */
const MAX_SETTLES = 200;

/**
 * Automatic settles (`pr-merged`, `idle`) that effectiveAttention derived but the store does not hold yet: the host
 * persists each with `settle` so it reaches the Settled history. Only items with an attention ref (`lifecycle.item`).
 */
function derivedSettles(ctx: Ctx, items: readonly Item[]): SidebarSettleRequest[] {
  const out: SidebarSettleRequest[] = [];
  for (const item of items) {
    if (out.length >= MAX_SETTLES) break;
    const ref = itemLifecycle(item)?.item;
    if (!ref) continue;
    const attention = itemAttention(ctx, item);
    if (!attention.settleUnstored || !attention.settledBy) continue;
    out.push({ item: ref, reason: attention.settledBy, ...(item.updatedAt ? { activityAt: item.updatedAt } : {}) });
  }
  return out;
}

/** Live process for a terminal (both hosts' presence): the agent running in it and the foreground program. */
export type SidebarLiveProcess = (sessionName: string) => { agent?: string | null; program?: { name: string } | null; lastReplyAt?: string | null } | null | undefined;

/** The connected computer from the host's terminal-session and project stores (the same inputs as buildCurrentComputer). */
export function sidebarComputerSource(input: Omit<CurrentComputerInput, "looseLabel">, live?: SidebarLiveProcess): SidebarComputerSource {
  const projectKeys = new Map<string, string>();
  const projects: SidebarProjectSource[] = [];
  const folders = projectHomeFolders(input.projects, input.sessions);
  for (const project of input.projects) {
    if (project.archivedAt) continue;
    projectKeys.set(project.slug, project.slug);
    if (project.id) projectKeys.set(project.id, project.slug);
    const folder = folders.get(project.slug);
    projects.push({ id: project.slug, name: project.name, ...(project.defaultBranch ? { branch: project.defaultBranch } : {}), ...(folder !== undefined ? { folder } : {}) });
  }
  const terminals = input.sessions.map((session): SidebarTerminalSource => {
    const status = sessionStatus(session);
    const meta = sessionMeta(session, status, input.now);
    const projectId = (session.projectId && projectKeys.get(session.projectId)) || (session.project && projectKeys.get(session.project)) || null;
    const presence = live?.(session.name);
    const agent = presence?.agent ?? session.agent ?? null;
    const program = presence?.program?.name ?? null;
    const currentFolder = sidebarLiveFolder(session.incarnation, session.currentFolder);
    return {
      id: session.name, title: sessionTitle(session), status, projectId,
      cwd: session.cwd ?? null, updatedAt: session.updatedAt ?? null, agent,
      ...(presence && presence.lastReplyAt !== undefined ? { lastReplyAt: presence.lastReplyAt } : {}),
      ...(session.exitCode !== undefined ? { exitCode: session.exitCode } : {}),
      ...(program ? { process: program } : {}), ...(currentFolder !== null ? { currentFolder } : {}),
      ...(meta ? { meta } : {}), ...(session.incarnation ? { incarnation: session.incarnation } : {}), ...(session.pinned !== undefined ? { pinned: session.pinned } : {}),
    };
  });
  return { id: input.id, label: input.label, kind: input.kind, connection: input.connection, projects, terminals };
}

/** Another computer the host already models as a TreeComputer (This Mac, SSH, fleet, paired nodes). */
export function sidebarComputerFromTree(tree: TreeComputer): SidebarComputerSource {
  const projects: SidebarProjectSource[] = [];
  const terminals: SidebarTerminalSource[] = [];
  for (const project of tree.projects) {
    if (!project.loose) projects.push({ id: project.id, name: project.name, ...(project.meta ? { branch: project.meta } : {}) });
    const projectId = project.loose ? null : project.id;
    const sessions = [
      ...project.sessions.map((session) => ({ session, checkout: null as string | null })),
      ...(project.workspaces ?? []).flatMap((workspace) => workspace.sessions.map((session) => ({ session, checkout: workspace.name }))),
    ];
    for (const { session, checkout } of sessions) {
      terminals.push({
        id: session.id, title: session.title, status: session.status, kind: session.kind, projectId,
        ...(session.meta ? { meta: session.meta } : {}), ...(session.incarnation ? { incarnation: session.incarnation } : {}), ...(session.ref ? { ref: session.ref } : {}),
        ...(session.agent ? { agent: session.agent } : {}), ...(session.process ? { process: session.process } : {}),
        ...(checkout ? { checkout } : {}),
      });
    }
  }
  return {
    id: tree.id, label: tree.label, kind: tree.kind, connection: tree.connection,
    ...(tree.meta ? { meta: tree.meta } : {}), ...(tree.stale ? { stale: true } : {}), projects, terminals,
  };
}
