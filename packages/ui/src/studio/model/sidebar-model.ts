import type { StudioTabRef } from "@matrix-os/contracts/studio";
import type { StudioComputerIconKind, StudioStatusKind } from "../icon-map.js";
import type { MachineConnection } from "../primitives/primitive-model.js";
import { COMPUTER_COLORS, type ComputerColor } from "../computers/computer-identity.js";
import type { SidebarConfig } from "./sidebar-config.js";
import {
  computerMeta, SIDEBAR_ROW_CAP, type SidebarGroupKind, type SidebarRow, type SidebarSpace, type SidebarSpaceKind, type TreeChat, type TreeComputer, type TreeSession,
} from "./session-tree.js";
import { sessionMeta, sessionStatus, sessionTitle, type CurrentComputerInput } from "./current-computer.js";

/**
 * Sidebar option A (requests/sidebar-option-a.md; Figma 95.1 `3566:282258`, Group by 95.1b `3566:282657`):
 * `buildSidebarModel(config, sources, state)` turns the declarative config and today's host data into the rows both
 * hosts render. Pure: the same input always yields the same rows.
 *
 * Decisions (slice 1):
 * - Spaces per computer, in this order: user spaces (WS-1 contract, none yet), adopted Herdr spaces (read-only, from
 *   nullable `herdrSpace` labels), repo-bound spaces (one per project), then a catch-all "Terminals" space holding
 *   every terminal in no other space (listed only when it has terminals).
 * - A terminal goes to its user space, else its Herdr space, else its project's space, else "Terminals".
 * - Chats: a chat with a project goes to that project's space/group; chats with no scope (all of today's chats) are
 *   listed in their own "All chats" group after the selected space's list (Space), under the current (first) computer
 *   (Computer), in "No project" (Project), or in "Chats" (Folder).
 * - The default space is the first space with items on the first computer that has one, else the first space.
 * - Idle shelf: items untouched for `idleShelfDays` (never working or needs-you) sit in a shelf at the end of their
 *   group. The shelf is closed by default; its key in the collapse store means OPEN (inverted), so the shared
 *   collapse memory needs no new store.
 * - Agents/subagents and split panes are slice 2: `SidebarTerminalSource.agentNodeId` / `paneId` and
 *   `SidebarSources.agents` are the typed extension points; they are accepted and not used yet.
 */

/** Row seam keys (requests/sidebar-option-a.md "Row seam"). */
export const sidebarTerminalKey = (computerId: string, terminalId: string) => `t:${computerId}:${terminalId}`;
export const sidebarSpaceKey = (computerId: string, spaceId: string) => `sp:${computerId}:${spaceId}`;
export const sidebarChatKey = (chatId: string) => `chat:${chatId}`;
export const sidebarComputerKey = (computerId: string) => `c:${computerId}`;

/** The catch-all space's id, and the projectId terminal rows outside a project carry (row menus read it). */
export const TERMINALS_SPACE_ID = "__terminals__";
const LOOSE_PROJECT_ID = "__loose__";
const DAY_MS = 86_400_000;

export interface SidebarTerminalSource {
  /** Canonical `workspaceId:tabId` (Electron This Mac/SSH: the local address). */
  id: string;
  title: string;
  status: StudioStatusKind;
  meta?: string;
  kind?: TreeSession["kind"];
  incarnation?: string;
  ref?: StudioTabRef;
  projectId?: string | null;
  /** Start folder (relative to home; "" or null is home). */
  cwd?: string | null;
  updatedAt?: string | null;
  pinned?: boolean;
  agent?: string | null;
  /** Herdr-adopted terminals (phase 3b): the native space and tab labels; null when not adopted. Read-only. */
  herdrSpace?: string | null;
  herdrTab?: string | null;
  /** Manual user-space assignment (WS-1 `terminal.tabs.moveToSpace`); null until that contract lands. */
  spaceId?: string | null;
  /** Slice 2 extension points: the WS-4 agent node owning this terminal, and its split pane. Unused today. */
  agentNodeId?: string | null;
  paneId?: string | null;
}

export interface SidebarProjectSource { id: string; name: string; branch?: string; repo?: string }
export interface SidebarUserSpaceSource { id: string; name: string; color?: ComputerColor; repo?: string }

export interface SidebarComputerSource {
  id: string;
  label: string;
  kind: StudioComputerIconKind;
  connection: MachineConnection;
  meta?: string;
  stale?: boolean;
  projects: readonly SidebarProjectSource[];
  terminals: readonly SidebarTerminalSource[];
  /** User-created spaces (WS-1 `terminal.spaces.list`); empty until that lands. */
  spaces?: readonly SidebarUserSpaceSource[];
}

export interface SidebarChatSource extends TreeChat {
  /** Defaults to the first (current) computer. */
  computerId?: string;
  projectId?: string | null;
  updatedAt?: string | null;
}

/** Slice 2: one WS-4 inventory node (agent or subagent). Typed now so hosts can pass it; not rendered yet. */
export interface SidebarAgentSource { computerId: string; nodeId: string; parentNodeId?: string | null; title: string; status: StudioStatusKind; terminalId?: string | null; incarnation?: string | null }

export interface SidebarSources {
  computers: readonly SidebarComputerSource[];
  chats?: readonly SidebarChatSource[];
  agents?: readonly SidebarAgentSource[];
  now: number;
}

export interface SidebarModelState {
  /** The selected space's key (`sp:<computerId>:<spaceId>`); the host keeps it. */
  selectedSpace?: string | null;
  collapsed?: Readonly<Record<string, boolean>>;
  filter?: string;
  cap?: number;
}

export interface SidebarModel {
  /** Space grouping only: computers › spaces for the top pane. */
  spaces: SidebarRow[];
  /** The list: the selected space's items, or every group of the other groupings. */
  rows: SidebarRow[];
  selectedSpaceKey: string | null;
}

type Item =
  | { kind: "terminal"; key: string; computer: SidebarComputerSource; terminal: SidebarTerminalSource; title: string; status: StudioStatusKind; updatedAt?: string | null }
  | { kind: "chat"; key: string; chat: SidebarChatSource; title: string; status: StudioStatusKind; updatedAt?: string | null };

const ACTIVE: ReadonlySet<StudioStatusKind> = new Set(["working", "needs-you"]);

function hash(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const spaceColor = (computerId: string, spaceId: string): ComputerColor => COMPUTER_COLORS[hash(`${computerId}\u0000${spaceId}`) % COMPUTER_COLORS.length]!;

function matches(filter: string, ...values: Array<string | undefined | null>): boolean {
  return values.some((value) => value?.toLowerCase().includes(filter));
}

function terminalItem(computer: SidebarComputerSource, terminal: SidebarTerminalSource): Item {
  return { kind: "terminal", key: sidebarTerminalKey(computer.id, terminal.id), computer, terminal, title: terminal.title, status: terminal.status, updatedAt: terminal.updatedAt };
}

function chatItem(chat: SidebarChatSource): Item {
  return { kind: "chat", key: sidebarChatKey(chat.id), chat, title: chat.title, status: chat.status, updatedAt: chat.updatedAt };
}

function itemRow(item: Item, depth: 1 | 2): SidebarRow {
  if (item.kind === "chat") {
    const { id, title, status, meta, ref } = item.chat;
    return { type: "chat", key: item.key, depth, chat: { id, title, status, ...(meta ? { meta } : {}), ...(ref ? { ref } : {}) }, pinned: false };
  }
  const t = item.terminal;
  const session: TreeSession = {
    id: t.id, title: t.title, kind: t.kind ?? "terminal", status: t.status,
    ...(t.incarnation ? { incarnation: t.incarnation } : {}), ...(t.meta ? { meta: t.meta } : {}), ...(t.ref ? { ref: t.ref } : {}),
  };
  return { type: "session", key: item.key, depth, computerId: item.computer.id, projectId: t.projectId ?? LOOSE_PROJECT_ID, session };
}

function treeComputer(computer: SidebarComputerSource): TreeComputer {
  return { id: computer.id, label: computer.label, kind: computer.kind, connection: computer.connection, ...(computer.meta ? { meta: computer.meta } : {}), ...(computer.stale ? { stale: true } : {}), projects: [] };
}

function computerRow(computer: SidebarComputerSource, expanded: boolean): SidebarRow {
  const running = computer.terminals.filter((t) => ACTIVE.has(t.status)).length;
  const tree = treeComputer(computer);
  return { type: "computer", key: sidebarComputerKey(computer.id), depth: 0, computer: tree, running, meta: computerMeta(tree, running), expanded };
}

/** "~", "~/projects/x", or an absolute path as-is. */
export function sidebarFolderLabel(cwd: string | null | undefined): string {
  const trimmed = (cwd ?? "").trim().replace(/\/+$/, "");
  if (!trimmed || trimmed === "~") return "~";
  if (trimmed.startsWith("/") || trimmed.startsWith("~/")) return trimmed;
  return `~/${trimmed.replace(/^\.\//, "")}`;
}

interface Builder {
  rows: SidebarRow[];
  push: (row: SidebarRow) => boolean;
  capped: () => boolean;
}

function builder(cap: number): Builder {
  const rows: SidebarRow[] = [];
  let capped = false;
  return {
    rows,
    push: (row) => {
      if (rows.length >= cap) { capped = true; return false; }
      rows.push(row);
      return true;
    },
    capped: () => capped,
  };
}

interface Ctx {
  config: SidebarConfig;
  now: number;
  filter: string;
  collapsed: Readonly<Record<string, boolean>>;
}

const isIdle = (ctx: Ctx, item: Item): boolean => {
  if (ACTIVE.has(item.status) || !item.updatedAt) return false;
  const at = Date.parse(item.updatedAt);
  return Number.isFinite(at) && ctx.now - at >= ctx.config.idleShelfDays * DAY_MS;
};

/** A group's items at depth 1, its idle ones in a closed-by-default shelf at the end. */
function pushItems(ctx: Ctx, b: Builder, parentKey: string, items: readonly Item[]): boolean {
  const active = items.filter((item) => !isIdle(ctx, item));
  const idle = items.filter((item) => isIdle(ctx, item));
  for (const item of active) if (!b.push(itemRow(item, 1))) return false;
  if (idle.length === 0) return true;
  const key = `g:idle:${parentKey}`;
  // Inverted: a key in the collapse store means the shelf is open.
  const expanded = Boolean(ctx.collapsed[key]) || Boolean(ctx.filter);
  if (!b.push({ type: "group", key, depth: 1, group: "idle", label: `Idle ${ctx.config.idleShelfDays}d+`, count: idle.length, collapsible: true, expanded })) return false;
  if (expanded) for (const item of idle) if (!b.push(itemRow(item, 2))) return false;
  return true;
}

interface GroupSpec { key: string; group: SidebarGroupKind; label: string; items: Item[]; computers: Set<string>; projectId?: string }

function pushGroups(ctx: Ctx, b: Builder, groups: readonly GroupSpec[], labelOf: (computerId: string) => string | undefined): void {
  for (const spec of groups) {
    const hit = !ctx.filter || matches(ctx.filter, spec.label);
    const items = hit ? spec.items : spec.items.filter((item) => matches(ctx.filter, item.title));
    if (items.length === 0) continue;
    const expanded = !ctx.collapsed[spec.key] || Boolean(ctx.filter);
    const only = spec.computers.size === 1 ? labelOf([...spec.computers][0]!) : undefined;
    const computerId = spec.computers.size === 1 ? [...spec.computers][0] : undefined;
    if (!b.push({
      type: "group", key: spec.key, depth: 0, group: spec.group, label: spec.label, count: items.length, collapsible: true, expanded,
      ...(only ? { meta: only } : {}), ...(computerId ? { computerId } : {}), ...(spec.projectId ? { projectId: spec.projectId } : {}),
    })) return;
    if (expanded && !pushItems(ctx, b, spec.key, items)) return;
  }
}

interface SpaceBucket { space: Omit<SidebarSpace, "count" | "running">; items: Item[] }

function computerSpaces(computer: SidebarComputerSource): { buckets: SpaceBucket[]; projectBucket: Map<string, SpaceBucket> } {
  const user = new Map<string, SpaceBucket>();
  for (const space of (computer.spaces ?? []).slice(0, 200)) {
    const id = `user:${space.id}`;
    user.set(space.id, { space: { id, name: space.name, kind: "user", color: space.color ?? spaceColor(computer.id, id), readOnly: false, ...(space.repo ? { meta: space.repo } : {}) }, items: [] });
  }
  const herdr = new Map<string, SpaceBucket>();
  const projects = new Map<string, SpaceBucket>();
  for (const project of computer.projects) {
    const id = `proj:${project.id}`;
    const meta = project.repo && project.repo !== project.name ? project.repo : project.branch;
    projects.set(project.id, { space: { id, name: project.name, kind: "project", color: spaceColor(computer.id, id), readOnly: true, projectId: project.id, ...(meta ? { meta } : {}) }, items: [] });
  }
  const loose: SpaceBucket = { space: { id: TERMINALS_SPACE_ID, name: "Terminals", kind: "terminals" satisfies SidebarSpaceKind, color: spaceColor(computer.id, TERMINALS_SPACE_ID), readOnly: true }, items: [] };
  for (const terminal of computer.terminals) {
    const item = terminalItem(computer, terminal);
    const assigned = terminal.spaceId ? user.get(terminal.spaceId) : undefined;
    if (assigned) { assigned.items.push(item); continue; }
    if (terminal.herdrSpace) {
      let bucket = herdr.get(terminal.herdrSpace);
      if (!bucket) {
        const id = `herdr:${terminal.herdrSpace}`;
        bucket = { space: { id, name: terminal.herdrSpace, kind: "herdr", color: spaceColor(computer.id, id), readOnly: true, meta: "Herdr" }, items: [] };
        herdr.set(terminal.herdrSpace, bucket);
      }
      bucket.items.push(item);
      continue;
    }
    const project = terminal.projectId ? projects.get(terminal.projectId) : undefined;
    (project ?? loose).items.push(item);
  }
  const buckets = [...user.values(), ...herdr.values(), ...projects.values(), ...(loose.items.length > 0 ? [loose] : [])];
  return { buckets, projectBucket: projects };
}

function buildSpaces(ctx: Ctx, sources: SidebarSources, state: SidebarModelState, cap: number): SidebarModel {
  const firstComputer = sources.computers[0]?.id;
  const perComputer = sources.computers.map((computer) => ({ computer, ...computerSpaces(computer) }));
  const globalChats: Item[] = [];
  for (const chat of sources.chats ?? []) {
    const owner = perComputer.find((entry) => entry.computer.id === (chat.computerId ?? firstComputer));
    const bucket = chat.projectId ? owner?.projectBucket.get(chat.projectId) : undefined;
    if (bucket) bucket.items.push(chatItem(chat));
    else globalChats.push(chatItem(chat));
  }
  // Which spaces stay visible under the search, and which of their items show.
  interface Visible { computer: SidebarComputerSource; bucket: SpaceBucket; key: string; items: Item[] }
  const visible: Visible[] = [];
  const shownComputers: Array<{ computer: SidebarComputerSource; spaces: Visible[] }> = [];
  for (const entry of perComputer) {
    const computerHit = !ctx.filter || matches(ctx.filter, entry.computer.label);
    const spaces: Visible[] = [];
    for (const bucket of entry.buckets) {
      const hit = computerHit || matches(ctx.filter, bucket.space.name);
      const items = hit ? bucket.items : bucket.items.filter((item) => matches(ctx.filter, item.title));
      if (!hit && items.length === 0) continue;
      spaces.push({ computer: entry.computer, bucket, key: sidebarSpaceKey(entry.computer.id, bucket.space.id), items });
    }
    if (!computerHit && spaces.length === 0) continue;
    shownComputers.push({ computer: entry.computer, spaces });
    visible.push(...spaces);
  }
  const chats = globalChats.filter((item) => !ctx.filter || matches(ctx.filter, item.title));
  const selected = visible.find((space) => space.key === state.selectedSpace)
    ?? visible.find((space) => space.items.length > 0)
    ?? visible[0]
    ?? null;

  const top = builder(cap);
  for (const { computer, spaces } of shownComputers) {
    const expanded = !ctx.collapsed[sidebarComputerKey(computer.id)] || Boolean(ctx.filter);
    if (!top.push(computerRow(computer, expanded))) break;
    if (!expanded) continue;
    for (const space of spaces) {
      const running = space.bucket.items.filter((item) => ACTIVE.has(item.status)).length;
      if (!top.push({ type: "space", key: space.key, depth: 1, computerId: computer.id, space: { ...space.bucket.space, count: space.bucket.items.length, running }, selected: space.key === selected?.key })) break;
    }
  }
  if (top.capped()) top.rows.push({ type: "cap", key: "cap:spaces", depth: 0, shown: top.rows.length });

  const list = builder(cap);
  if (selected) {
    const pinned = takePinned(ctx, [...selected.items, ...chats]);
    pushPinned(ctx, list, pinned);
    const rest = selected.items.filter((item) => !pinned.includes(item));
    if (list.push({ type: "group", key: `g:in:${selected.key}`, depth: 0, group: "in-space", label: `In ${selected.bucket.space.name}`, count: rest.length, collapsible: false, expanded: true, computerId: selected.computer.id, ...(selected.bucket.space.projectId ? { projectId: selected.bucket.space.projectId } : {}) })) {
      pushItems(ctx, list, selected.key, rest);
    }
    // ui-review: chats have no space yet, so they get their own "All chats" group instead of looking space-owned.
    const restChats = chats.filter((item) => !pinned.includes(item));
    if (restChats.length > 0) pushGroups(ctx, list, [{ key: "g:chats", group: "chats", label: "All chats", items: restChats, computers: new Set() }], () => undefined);
  } else if (chats.length > 0) {
    pushGroups(ctx, list, [{ key: "g:chats", group: "chats", label: "Chats", items: chats, computers: new Set() }], () => undefined);
  }
  if (list.capped()) list.rows.push({ type: "cap", key: "cap", depth: 0, shown: list.rows.length });
  return { spaces: top.rows, rows: list.rows, selectedSpaceKey: selected?.key ?? null };
}

/** Items whose key is pinned in the config, in pin order. */
function takePinned(ctx: Ctx, items: readonly Item[]): Item[] {
  if (ctx.config.pins.length === 0) return [];
  const byKey = new Map(items.map((item) => [item.key, item]));
  return ctx.config.pins.flatMap((key) => {
    const item = byKey.get(key);
    return item && (!ctx.filter || matches(ctx.filter, item.title)) ? [item] : [];
  });
}

function pushPinned(ctx: Ctx, b: Builder, pinned: readonly Item[]): void {
  if (pinned.length === 0) return;
  const key = "g:pinned";
  const expanded = !ctx.collapsed[key] || Boolean(ctx.filter);
  if (!b.push({ type: "group", key, depth: 0, group: "pinned", label: "Pinned", count: pinned.length, collapsible: true, expanded })) return;
  if (expanded) for (const item of pinned) if (!b.push(itemRow(item, 1))) return;
}

function allItems(sources: SidebarSources): { terminals: Item[]; chats: Item[] } {
  return {
    terminals: sources.computers.flatMap((computer) => computer.terminals.map((terminal) => terminalItem(computer, terminal))),
    chats: (sources.chats ?? []).map(chatItem),
  };
}

function buildComputer(ctx: Ctx, sources: SidebarSources, cap: number): SidebarModel {
  const b = builder(cap);
  const { terminals, chats } = allItems(sources);
  const pinned = takePinned(ctx, [...terminals, ...chats]);
  pushPinned(ctx, b, pinned);
  const firstComputer = sources.computers[0]?.id;
  for (const computer of sources.computers) {
    const computerHit = !ctx.filter || matches(ctx.filter, computer.label);
    const own = [
      ...terminals.filter((item) => item.kind === "terminal" && item.computer.id === computer.id),
      ...chats.filter((item) => item.kind === "chat" && (item.chat.computerId ?? firstComputer) === computer.id),
    ].filter((item) => !pinned.includes(item));
    const items = computerHit ? own : own.filter((item) => matches(ctx.filter, item.title));
    if (!computerHit && items.length === 0) continue;
    const key = sidebarComputerKey(computer.id);
    const expanded = !ctx.collapsed[key] || Boolean(ctx.filter);
    if (!b.push(computerRow(computer, expanded))) break;
    if (expanded && !pushItems(ctx, b, key, items)) break;
    if (b.capped()) break;
  }
  if (b.capped()) b.rows.push({ type: "cap", key: "cap", depth: 0, shown: b.rows.length });
  return { spaces: [], rows: b.rows, selectedSpaceKey: null };
}

function buildProject(ctx: Ctx, sources: SidebarSources, cap: number): SidebarModel {
  const b = builder(cap);
  const { terminals, chats } = allItems(sources);
  const pinned = takePinned(ctx, [...terminals, ...chats]);
  pushPinned(ctx, b, pinned);
  const firstComputer = sources.computers[0]?.id;
  const groups = new Map<string, GroupSpec>();
  const projectName = new Map<string, string>();
  for (const computer of sources.computers) {
    for (const project of computer.projects) {
      projectName.set(`${computer.id}\u0000${project.id}`, project.name);
      const key = `g:project:${project.name.toLowerCase()}`;
      if (!groups.has(key)) groups.set(key, { key, group: "project", label: project.name, items: [], computers: new Set(), projectId: project.id });
    }
  }
  const none: GroupSpec = { key: "g:no-project", group: "no-project", label: "No project", items: [], computers: new Set() };
  const place = (item: Item, computerId: string | undefined, projectId: string | null | undefined) => {
    const name = computerId && projectId ? projectName.get(`${computerId}\u0000${projectId}`) : undefined;
    const spec = name ? groups.get(`g:project:${name.toLowerCase()}`)! : none;
    spec.items.push(item);
    if (computerId) spec.computers.add(computerId);
  };
  for (const item of terminals) if (item.kind === "terminal" && !pinned.includes(item)) place(item, item.computer.id, item.terminal.projectId);
  for (const item of chats) if (item.kind === "chat" && !pinned.includes(item)) place(item, item.chat.computerId ?? firstComputer, item.chat.projectId);
  const labelOf = (id: string) => sources.computers.find((computer) => computer.id === id)?.label;
  pushGroups(ctx, b, [...groups.values(), none], labelOf);
  if (b.capped()) b.rows.push({ type: "cap", key: "cap", depth: 0, shown: b.rows.length });
  return { spaces: [], rows: b.rows, selectedSpaceKey: null };
}

function buildFolder(ctx: Ctx, sources: SidebarSources, cap: number): SidebarModel {
  const b = builder(cap);
  const { terminals, chats } = allItems(sources);
  const pinned = takePinned(ctx, [...terminals, ...chats]);
  pushPinned(ctx, b, pinned);
  const groups = new Map<string, GroupSpec>();
  for (const item of terminals) {
    if (item.kind !== "terminal" || pinned.includes(item)) continue;
    const label = sidebarFolderLabel(item.terminal.cwd);
    const key = `g:folder:${label}`;
    const spec = groups.get(key) ?? { key, group: "folder" as const, label, items: [], computers: new Set<string>() };
    spec.items.push(item);
    spec.computers.add(item.computer.id);
    groups.set(key, spec);
  }
  const chatGroup: GroupSpec = { key: "g:chats", group: "chats", label: "Chats", items: chats.filter((item) => !pinned.includes(item)), computers: new Set() };
  const labelOf = (id: string) => sources.computers.find((computer) => computer.id === id)?.label;
  pushGroups(ctx, b, [...groups.values(), chatGroup], labelOf);
  if (b.capped()) b.rows.push({ type: "cap", key: "cap", depth: 0, shown: b.rows.length });
  return { spaces: [], rows: b.rows, selectedSpaceKey: null };
}

export function buildSidebarModel(config: SidebarConfig, sources: SidebarSources, state: SidebarModelState = {}): SidebarModel {
  const ctx: Ctx = { config, now: sources.now, filter: state.filter?.trim().toLowerCase() ?? "", collapsed: state.collapsed ?? {} };
  const cap = state.cap ?? SIDEBAR_ROW_CAP;
  switch (config.groupBy) {
    case "computer": return buildComputer(ctx, sources, cap);
    case "project": return buildProject(ctx, sources, cap);
    case "folder": return buildFolder(ctx, sources, cap);
    default: return buildSpaces(ctx, sources, state, cap);
  }
}

/** The connected computer from the host's terminal-session and project stores (the same inputs as buildCurrentComputer). */
export function sidebarComputerSource(input: Omit<CurrentComputerInput, "looseLabel">): SidebarComputerSource {
  const projectKeys = new Map<string, string>();
  const projects: SidebarProjectSource[] = [];
  for (const project of input.projects) {
    if (project.archivedAt) continue;
    projectKeys.set(project.slug, project.slug);
    if (project.id) projectKeys.set(project.id, project.slug);
    projects.push({ id: project.slug, name: project.name, ...(project.defaultBranch ? { branch: project.defaultBranch } : {}) });
  }
  const terminals = input.sessions.map((session): SidebarTerminalSource => {
    const status = sessionStatus(session);
    const meta = sessionMeta(session, status, input.now);
    const projectId = (session.projectId && projectKeys.get(session.projectId)) || (session.project && projectKeys.get(session.project)) || null;
    return {
      id: session.name, title: sessionTitle(session), status, projectId,
      cwd: session.cwd ?? null, updatedAt: session.updatedAt ?? null, agent: session.agent ?? null,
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
    const sessions = [...project.sessions, ...(project.workspaces ?? []).flatMap((workspace) => workspace.sessions)];
    for (const session of sessions) {
      terminals.push({
        id: session.id, title: session.title, status: session.status, kind: session.kind, projectId,
        ...(session.meta ? { meta: session.meta } : {}), ...(session.incarnation ? { incarnation: session.incarnation } : {}), ...(session.ref ? { ref: session.ref } : {}),
      });
    }
  }
  return {
    id: tree.id, label: tree.label, kind: tree.kind, connection: tree.connection,
    ...(tree.meta ? { meta: tree.meta } : {}), ...(tree.stale ? { stale: true } : {}), projects, terminals,
  };
}
