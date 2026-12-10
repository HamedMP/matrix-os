import type { StudioTabRef } from "@matrix-os/contracts/studio";
import type { StudioComputerIconKind, StudioStatusKind } from "../icon-map.js";
import type { MachineConnection } from "../primitives/primitive-model.js";
import { COMPUTER_COLORS, type ComputerColor } from "../computers/computer-identity.js";
import type { SidebarConfig } from "./sidebar-config.js";
import {
  computerMeta, SIDEBAR_ROW_CAP, type SidebarGroupKind, type SidebarRow, type SidebarSpace, type SidebarSpaceKind, type TreeChat, type TreeComputer, type TreeSession,
} from "./session-tree.js";
import { sessionMeta, sessionStatus, sessionTitle, type CurrentComputerInput } from "./current-computer.js";
import {
  computerForest, filterForest, forestActive, pushForest, type ForestItem, type ForestRowContext, type SidebarAgentSource, type SidebarHerdrSource, type SidebarSplitSource,
} from "./sidebar-forest.js";

/**
 * Sidebar option A (requests/sidebar-option-a.md; Figma 95.1 `3566:282258`, Group by 95.1b `3566:282657`):
 * `buildSidebarModel(config, sources, state)` turns the declarative config and today's host data into the rows both
 * hosts render. Pure: the same input always yields the same rows.
 *
 * Decisions (slice 1):
 * - Spaces per computer, in this order: user spaces (WS-1 contract, none yet), Herdr spaces (read-only: adopted
 *   workspaces and discovered terminals, one per Herdr session › space), repo-bound spaces (one per project), then a
 *   catch-all "Terminals" space holding every terminal in no other space (listed only when it has terminals).
 * - A terminal goes to its user space, else its Herdr space, else its project's space, else "Terminals".
 * - Chats: a chat with a project goes to that project's space/group; chats with no scope (all of today's chats) are
 *   listed in their own "All chats" group after the selected space's list (Space), under the current (first) computer
 *   (Computer), in "No project" (Project), or in "Chats" (Folder).
 * - The default space is the first space with items on the first computer that has one, else the first space.
 * - Idle shelf: items untouched for `idleShelfDays` (never working or needs-you) sit in a shelf at the end of their
 *   group. The shelf is closed by default; its key in the collapse store means OPEN (inverted), so the shared
 *   collapse memory needs no new store.
 *
 * Slice 2 (sidebar-forest.ts): agents hold their subagents and terminals, splits hold their panes, in every grouping;
 * the item is placed by its anchor terminal. Herdr: the Space grouping lists one space per Herdr session › space with
 * the native tabs as groups inside; the other groupings list one "Herdr · <session>" group per session with a sub-group
 * per space.
 */

export { sidebarTerminalKey } from "./sidebar-forest.js";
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
  /** The agent running in it (presence first): its logo shows on the row (Figma 95.14). */
  agent?: string | null;
  /** The foreground program ("zsh", "bun"), shown grey after the name. */
  process?: string | null;
  /** Adopted Herdr terminals (phase 3b, `scopes=herdr`): the session, native space and tab; null when not adopted. */
  herdrSession?: string | null;
  herdrSpaceId?: string | null;
  herdrSpace?: string | null;
  herdrTabId?: string | null;
  herdrTab?: string | null;
  /** Manual user-space assignment (WS-1 `terminal.tabs.moveToSpace`); null until that contract lands. */
  spaceId?: string | null;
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
  /** Studio terminal tabs the user split (client pane trees). */
  splits?: readonly SidebarSplitSource[];
  /** Discovered Herdr sessions (read-only); null or absent when the gateway has no Herdr import (404). */
  herdr?: SidebarHerdrSource | null;
}

export interface SidebarChatSource extends TreeChat {
  /** Defaults to the first (current) computer. */
  computerId?: string;
  projectId?: string | null;
  updatedAt?: string | null;
}

export type { SidebarAgentSource, SidebarHerdrSource, SidebarSplitSource } from "./sidebar-forest.js";

export interface SidebarSources {
  computers: readonly SidebarComputerSource[];
  chats?: readonly SidebarChatSource[];
  /** WS-4 inventory nodes of every computer (`sidebarAgentsFromNodes`). */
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
  | { kind: "node"; key: string; computer: SidebarComputerSource; node: ForestItem; title: string; status: StudioStatusKind; updatedAt?: string | null }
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

function nodeItems(computer: SidebarComputerSource, agents: readonly SidebarAgentSource[]): Item[] {
  return computerForest(computer, agents).map((node) => ({ kind: "node", key: node.key, computer, node, title: node.title, status: node.status, updatedAt: node.updatedAt }));
}

function chatItem(chat: SidebarChatSource): Item {
  return { kind: "chat", key: sidebarChatKey(chat.id), chat, title: chat.title, status: chat.status, updatedAt: chat.updatedAt };
}

const isActive = (item: Item) => (item.kind === "node" ? forestActive(item.node) : ACTIVE.has(item.status));

/** The item narrowed to the search (a node keeps its matching children), or null. */
function filterItem(ctx: Ctx, item: Item): Item | null {
  if (!ctx.filter) return item;
  if (item.kind === "chat") return matches(ctx.filter, item.title) ? item : null;
  const node = filterForest(item.node, ctx.filter);
  return node ? { ...item, node } : null;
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
  projectNames: Map<string, ReadonlyMap<string, string>>;
}

function rowContext(ctx: Ctx, computer: SidebarComputerSource): ForestRowContext {
  let projects = ctx.projectNames.get(computer.id);
  if (!projects) {
    projects = new Map(computer.projects.map((project) => [project.id, project.name]));
    ctx.projectNames.set(computer.id, projects);
  }
  return { looseProjectId: LOOSE_PROJECT_ID, projects };
}

const isIdle = (ctx: Ctx, item: Item): boolean => {
  if (isActive(item) || !item.updatedAt) return false;
  const at = Date.parse(item.updatedAt);
  return Number.isFinite(at) && ctx.now - at >= ctx.config.idleShelfDays * DAY_MS;
};

/** One item's rows at `depth`: a chat row, or a node with its children. */
function pushItem(ctx: Ctx, b: Builder, item: Item, depth: number): boolean {
  if (item.kind === "chat") {
    const { id, title, status, meta, ref } = item.chat;
    return b.push({ type: "chat", key: item.key, depth, chat: { id, title, status, ...(meta ? { meta } : {}), ...(ref ? { ref } : {}) }, pinned: false });
  }
  return pushForest(b.push, item.node, depth, { collapsed: ctx.collapsed, filtering: Boolean(ctx.filter), row: rowContext(ctx, item.computer) });
}

/** A group's items at `depth`, its idle ones in a closed-by-default shelf at the end. */
function pushItems(ctx: Ctx, b: Builder, parentKey: string, items: readonly Item[], depth = 1): boolean {
  const active = items.filter((item) => !isIdle(ctx, item));
  const idle = items.filter((item) => isIdle(ctx, item));
  for (const item of active) if (!pushItem(ctx, b, item, depth)) return false;
  if (idle.length === 0) return true;
  const key = `g:idle:${parentKey}`;
  // Inverted: a key in the collapse store means the shelf is open.
  const expanded = Boolean(ctx.collapsed[key]) || Boolean(ctx.filter);
  if (!b.push({ type: "group", key, depth, group: "idle", label: `Idle ${ctx.config.idleShelfDays}d+`, count: idle.length, collapsible: true, expanded })) return false;
  if (expanded) for (const item of idle) if (!pushItem(ctx, b, item, depth + 1)) return false;
  return true;
}

interface GroupSpec { key: string; group: SidebarGroupKind; label: string; items: Item[]; computers: Set<string>; projectId?: string }

function pushGroups(ctx: Ctx, b: Builder, groups: readonly GroupSpec[], labelOf: (computerId: string) => string | undefined): void {
  for (const spec of groups) {
    const hit = !ctx.filter || matches(ctx.filter, spec.label);
    const items = hit ? spec.items : spec.items.flatMap((item) => filterItem(ctx, item) ?? []);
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

// ── Herdr ──────────────────────────────────────────────────────────────────────────────────────────────────────

interface HerdrPlace { session: string; spaceId: string; spaceName: string | null; tabId: string | null; tabName: string | null }

/** Where a node sits in Herdr (adopted terminal or discovered one), or null for an ordinary item. */
function herdrPlace(item: Item): HerdrPlace | null {
  if (item.kind !== "node") return null;
  const h = item.node.herdr;
  if (h) return { session: h.session, spaceId: h.spaceId ?? "__none__", spaceName: h.spaceName, tabId: h.tabId, tabName: h.tabName };
  const anchor = item.node.anchor;
  if (anchor?.herdrSession) {
    return { session: anchor.herdrSession, spaceId: anchor.herdrSpaceId ?? anchor.herdrSpace ?? "__none__", spaceName: anchor.herdrSpace ?? null, tabId: anchor.herdrTabId ?? null, tabName: anchor.herdrTab ?? null };
  }
  return null;
}

/** Herdr's own order of sessions and spaces (discovery), so adopted-only spaces never jump ahead. */
function herdrRank(computer: SidebarComputerSource): (session: string, spaceId: string) => number {
  const rank = new Map<string, number>();
  for (const session of computer.herdr?.sessions ?? []) {
    for (const terminal of session.terminals) {
      const key = `${session.session}\u0000${terminal.spaceId ?? "__none__"}`;
      if (!rank.has(key)) rank.set(key, rank.size);
    }
  }
  return (session, spaceId) => rank.get(`${session}\u0000${spaceId}`) ?? Number.MAX_SAFE_INTEGER;
}

const herdrSessionLabel = (session: string) => `Herdr · ${session}`;
const herdrSpaceLabel = (place: HerdrPlace) => place.spaceName ?? (place.spaceId === "__none__" ? "No space" : place.spaceId);

/** Items of one Herdr space, grouped by their native tab (items with no tab first). */
function pushHerdrTabs(ctx: Ctx, b: Builder, parentKey: string, items: readonly Item[], depth: number): boolean {
  const loose = items.filter((item) => !herdrPlace(item)?.tabId);
  if (!pushItems(ctx, b, parentKey, loose, depth)) return false;
  const tabs = new Map<string, { label: string; items: Item[] }>();
  for (const item of items) {
    const place = herdrPlace(item);
    if (!place?.tabId) continue;
    const entry = tabs.get(place.tabId) ?? { label: place.tabName ?? `Tab ${place.tabId}`, items: [] };
    entry.items.push(item);
    tabs.set(place.tabId, entry);
  }
  for (const [tabId, tab] of tabs) {
    const key = `g:htab:${parentKey}:${tabId}`;
    const expanded = !ctx.collapsed[key] || Boolean(ctx.filter);
    if (!b.push({ type: "group", key, depth, group: "herdr-tab", label: tab.label, count: tab.items.length, collapsible: true, expanded })) return false;
    if (expanded && !pushItems(ctx, b, key, tab.items, depth + 1)) return false;
  }
  return true;
}

/** Non-Space groupings: one "Herdr · <session>" group per session, a sub-group per space, native tabs kept in order. */
function pushHerdrGroups(ctx: Ctx, b: Builder, computer: SidebarComputerSource, items: readonly Item[], depth: number, meta?: string): boolean {
  const sessions = new Map<string, Map<string, { place: HerdrPlace; items: Item[] }>>();
  for (const item of items) {
    const place = herdrPlace(item);
    if (!place) continue;
    const spaces = sessions.get(place.session) ?? new Map();
    const space = spaces.get(place.spaceId) ?? { place, items: [] };
    space.items.push(item);
    spaces.set(place.spaceId, space);
    sessions.set(place.session, spaces);
  }
  const rank = herdrRank(computer);
  for (const [session, spaces] of sessions) {
    const key = `g:herdr:${computer.id}:${session}`;
    const ordered = [...spaces.values()].sort((a, b) => rank(session, a.place.spaceId) - rank(session, b.place.spaceId));
    const visible = ordered.map((space) => ({ ...space, items: ctx.filter && !matches(ctx.filter, herdrSpaceLabel(space.place)) ? space.items.flatMap((item) => filterItem(ctx, item) ?? []) : space.items }))
      .filter((space) => space.items.length > 0);
    if (visible.length === 0) continue;
    const expanded = !ctx.collapsed[key] || Boolean(ctx.filter);
    const count = visible.reduce((sum, space) => sum + space.items.length, 0);
    if (!b.push({ type: "group", key, depth, group: "herdr", label: herdrSessionLabel(session), count, collapsible: true, expanded, computerId: computer.id, ...(meta ? { meta } : {}) })) return false;
    if (!expanded) continue;
    for (const space of visible) {
      const spaceKey = `g:hspace:${computer.id}:${session}:${space.place.spaceId}`;
      const open = !ctx.collapsed[spaceKey] || Boolean(ctx.filter);
      if (!b.push({ type: "group", key: spaceKey, depth: depth + 1, group: "herdr-space", label: herdrSpaceLabel(space.place), count: space.items.length, collapsible: true, expanded: open, computerId: computer.id })) return false;
      if (open && !pushHerdrTabs(ctx, b, spaceKey, space.items, depth + 2)) return false;
    }
  }
  return true;
}

// ── Group by Space ─────────────────────────────────────────────────────────────────────────────────────────────

interface SpaceBucket { space: Omit<SidebarSpace, "count" | "running">; items: Item[] }

function computerSpaces(computer: SidebarComputerSource, agents: readonly SidebarAgentSource[]): { buckets: SpaceBucket[]; projectBucket: Map<string, SpaceBucket> } {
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
  const herdrBucket = (id: string, name: string, meta: string): SpaceBucket => {
    let bucket = herdr.get(id);
    if (!bucket) {
      bucket = { space: { id, name, kind: "herdr", color: spaceColor(computer.id, id), readOnly: true, meta }, items: [] };
      herdr.set(id, bucket);
    }
    return bucket;
  };
  const rank = herdrRank(computer);
  const herdrRanks = new Map<string, number>();
  for (const item of nodeItems(computer, agents)) {
    if (item.kind !== "node") continue;
    const anchor = item.node.anchor;
    const assigned = anchor?.spaceId ? user.get(anchor.spaceId) : undefined;
    if (assigned) { assigned.items.push(item); continue; }
    const place = herdrPlace(item);
    if (place) {
      herdrBucket(`herdr:${place.session}:${place.spaceId}`, `${herdrSessionLabel(place.session)} › ${herdrSpaceLabel(place)}`, "Herdr").items.push(item);
      herdrRanks.set(`herdr:${place.session}:${place.spaceId}`, rank(place.session, place.spaceId));
      continue;
    }
    // Slice 1: an adopted label with no session (older hosts) still gets its own read-only space.
    if (anchor?.herdrSpace) { herdrBucket(`herdr:${anchor.herdrSpace}`, anchor.herdrSpace, "Herdr").items.push(item); continue; }
    const project = anchor?.projectId ? projects.get(anchor.projectId) : undefined;
    (project ?? loose).items.push(item);
  }
  const herdrSpaces = [...herdr.values()].sort((a, b) => (herdrRanks.get(a.space.id) ?? Number.MAX_SAFE_INTEGER) - (herdrRanks.get(b.space.id) ?? Number.MAX_SAFE_INTEGER));
  const buckets = [...user.values(), ...herdrSpaces, ...projects.values(), ...(loose.items.length > 0 ? [loose] : [])];
  return { buckets, projectBucket: projects };
}

function buildSpaces(ctx: Ctx, sources: SidebarSources, state: SidebarModelState, cap: number): SidebarModel {
  const firstComputer = sources.computers[0]?.id;
  const perComputer = sources.computers.map((computer) => ({ computer, ...computerSpaces(computer, sources.agents ?? []) }));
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
      const items = hit ? bucket.items : bucket.items.flatMap((item) => filterItem(ctx, item) ?? []);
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
      const running = space.bucket.items.filter(isActive).length;
      if (!top.push({ type: "space", key: space.key, depth: 1, computerId: computer.id, space: { ...space.bucket.space, count: space.bucket.items.length, running }, selected: space.key === selected?.key })) break;
    }
  }
  if (top.capped()) top.rows.push({ type: "cap", key: "cap:spaces", depth: 0, shown: top.rows.length });

  const list = builder(cap);
  if (selected) {
    const pinned = takePinned(ctx, [...selected.items, ...chats]);
    pushPinned(ctx, list, pinned);
    const rest = selected.items.filter((item) => !pinned.some((pin) => pin.key === item.key));
    if (list.push({ type: "group", key: `g:in:${selected.key}`, depth: 0, group: "in-space", label: `In ${selected.bucket.space.name}`, count: rest.length, collapsible: false, expanded: true, computerId: selected.computer.id, ...(selected.bucket.space.projectId ? { projectId: selected.bucket.space.projectId } : {}) })) {
      if (selected.bucket.space.kind === "herdr") pushHerdrTabs(ctx, list, selected.key, rest, 1);
      else pushItems(ctx, list, selected.key, rest);
    }
    // ui-review: chats have no space yet, so they get their own "All chats" group instead of looking space-owned.
    const restChats = chats.filter((item) => !pinned.some((pin) => pin.key === item.key));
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
    const shown = item ? filterItem(ctx, item) : null;
    return shown ? [shown] : [];
  });
}

function pushPinned(ctx: Ctx, b: Builder, pinned: readonly Item[]): void {
  if (pinned.length === 0) return;
  const key = "g:pinned";
  const expanded = !ctx.collapsed[key] || Boolean(ctx.filter);
  if (!b.push({ type: "group", key, depth: 0, group: "pinned", label: "Pinned", count: pinned.length, collapsible: true, expanded })) return;
  if (expanded) for (const item of pinned) if (!pushItem(ctx, b, item, 1)) return;
}

function allItems(sources: SidebarSources): { nodes: Item[]; chats: Item[] } {
  return {
    nodes: sources.computers.flatMap((computer) => nodeItems(computer, sources.agents ?? [])),
    chats: (sources.chats ?? []).map(chatItem),
  };
}

const notPinned = (pinned: readonly Item[]) => (item: Item) => !pinned.some((pin) => pin.key === item.key);

function buildComputer(ctx: Ctx, sources: SidebarSources, cap: number): SidebarModel {
  const b = builder(cap);
  const { nodes, chats } = allItems(sources);
  const pinned = takePinned(ctx, [...nodes, ...chats]);
  pushPinned(ctx, b, pinned);
  const firstComputer = sources.computers[0]?.id;
  for (const computer of sources.computers) {
    const computerHit = !ctx.filter || matches(ctx.filter, computer.label);
    const own = [
      ...nodes.filter((item) => item.kind === "node" && item.computer.id === computer.id),
      ...chats.filter((item) => item.kind === "chat" && (item.chat.computerId ?? firstComputer) === computer.id),
    ].filter(notPinned(pinned));
    const herdrItems = own.filter((item) => herdrPlace(item));
    const plain = own.filter((item) => !herdrPlace(item));
    const items = computerHit ? plain : plain.flatMap((item) => filterItem(ctx, item) ?? []);
    const herdrShown = computerHit ? herdrItems : herdrItems.flatMap((item) => filterItem(ctx, item) ?? []);
    if (!computerHit && items.length === 0 && herdrShown.length === 0) continue;
    const key = sidebarComputerKey(computer.id);
    const expanded = !ctx.collapsed[key] || Boolean(ctx.filter);
    if (!b.push(computerRow(computer, expanded))) break;
    if (expanded && !pushItems(ctx, b, key, items)) break;
    if (expanded && !pushHerdrGroups({ ...ctx, filter: computerHit ? "" : ctx.filter }, b, computer, herdrShown, 1)) break;
    if (b.capped()) break;
  }
  if (b.capped()) b.rows.push({ type: "cap", key: "cap", depth: 0, shown: b.rows.length });
  return { spaces: [], rows: b.rows, selectedSpaceKey: null };
}

function pushAllHerdr(ctx: Ctx, b: Builder, sources: SidebarSources, items: readonly Item[]): void {
  for (const computer of sources.computers) {
    const own = items.filter((item) => item.kind === "node" && item.computer.id === computer.id);
    if (own.length > 0 && !pushHerdrGroups(ctx, b, computer, own, 0, sources.computers.length > 1 ? computer.label : undefined)) return;
  }
}

function buildProject(ctx: Ctx, sources: SidebarSources, cap: number): SidebarModel {
  const b = builder(cap);
  const { nodes, chats } = allItems(sources);
  const pinned = takePinned(ctx, [...nodes, ...chats]);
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
  const rest = nodes.filter(notPinned(pinned));
  for (const item of rest) if (item.kind === "node" && !herdrPlace(item)) place(item, item.computer.id, item.node.anchor?.projectId);
  for (const item of chats) if (item.kind === "chat" && notPinned(pinned)(item)) place(item, item.chat.computerId ?? firstComputer, item.chat.projectId);
  const labelOf = (id: string) => sources.computers.find((computer) => computer.id === id)?.label;
  pushGroups(ctx, b, [...groups.values(), none], labelOf);
  pushAllHerdr(ctx, b, sources, rest.filter((item) => herdrPlace(item)));
  if (b.capped()) b.rows.push({ type: "cap", key: "cap", depth: 0, shown: b.rows.length });
  return { spaces: [], rows: b.rows, selectedSpaceKey: null };
}

function buildFolder(ctx: Ctx, sources: SidebarSources, cap: number): SidebarModel {
  const b = builder(cap);
  const { nodes, chats } = allItems(sources);
  const pinned = takePinned(ctx, [...nodes, ...chats]);
  pushPinned(ctx, b, pinned);
  const groups = new Map<string, GroupSpec>();
  const rest = nodes.filter(notPinned(pinned));
  for (const item of rest) {
    if (item.kind !== "node" || herdrPlace(item)) continue;
    const label = sidebarFolderLabel(item.node.anchor?.cwd);
    const key = `g:folder:${label}`;
    const spec = groups.get(key) ?? { key, group: "folder" as const, label, items: [], computers: new Set<string>() };
    spec.items.push(item);
    spec.computers.add(item.computer.id);
    groups.set(key, spec);
  }
  const chatGroup: GroupSpec = { key: "g:chats", group: "chats", label: "Chats", items: chats.filter(notPinned(pinned)), computers: new Set() };
  const labelOf = (id: string) => sources.computers.find((computer) => computer.id === id)?.label;
  pushGroups(ctx, b, [...groups.values(), chatGroup], labelOf);
  pushAllHerdr(ctx, b, sources, rest.filter((item) => herdrPlace(item)));
  if (b.capped()) b.rows.push({ type: "cap", key: "cap", depth: 0, shown: b.rows.length });
  return { spaces: [], rows: b.rows, selectedSpaceKey: null };
}

export function buildSidebarModel(config: SidebarConfig, sources: SidebarSources, state: SidebarModelState = {}): SidebarModel {
  const ctx: Ctx = { config, now: sources.now, filter: state.filter?.trim().toLowerCase() ?? "", collapsed: state.collapsed ?? {}, projectNames: new Map() };
  const cap = state.cap ?? SIDEBAR_ROW_CAP;
  switch (config.groupBy) {
    case "computer": return buildComputer(ctx, sources, cap);
    case "project": return buildProject(ctx, sources, cap);
    case "folder": return buildFolder(ctx, sources, cap);
    default: return buildSpaces(ctx, sources, state, cap);
  }
}

/** Live process for a terminal (both hosts' presence): the agent running in it and the foreground program. */
export type SidebarLiveProcess = (sessionName: string) => { agent?: string | null; program?: { name: string } | null } | null | undefined;

/** The connected computer from the host's terminal-session and project stores (the same inputs as buildCurrentComputer). */
export function sidebarComputerSource(input: Omit<CurrentComputerInput, "looseLabel">, live?: SidebarLiveProcess): SidebarComputerSource {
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
    const presence = live?.(session.name);
    const agent = presence?.agent ?? session.agent ?? null;
    const program = presence?.program?.name ?? null;
    return {
      id: session.name, title: sessionTitle(session), status, projectId,
      cwd: session.cwd ?? null, updatedAt: session.updatedAt ?? null, agent,
      ...(program ? { process: program } : {}),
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
        ...(session.agent ? { agent: session.agent } : {}), ...(session.process ? { process: session.process } : {}),
      });
    }
  }
  return {
    id: tree.id, label: tree.label, kind: tree.kind, connection: tree.connection,
    ...(tree.meta ? { meta: tree.meta } : {}), ...(tree.stale ? { stale: true } : {}), projects, terminals,
  };
}
