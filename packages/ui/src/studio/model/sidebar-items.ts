import type { AttentionItemFacts, EffectiveAttention } from "@matrix-os/contracts/studio";
import type { StudioStatusKind } from "../icon-map.js";
import type { SidebarModelConfig, SidebarThenBy } from "./sidebar-config.js";
import type { SidebarChatScope, SidebarRow, SidebarSpanDecoration } from "./session-tree.js";
import { filterForest, pushForest, type ForestItem, type ForestRowContext } from "./sidebar-forest.js";
import {
  attentionStatusOf, lifecycleAttention, lifecycleAttentionState, SIDEBAR_STATUS_SHELVES, sidebarRollup, sidebarStatusShelf, urgentShelf, type SidebarLifecycleFacts, type SidebarStatusShelf,
} from "./sidebar-shelves.js";
import type { SidebarChatSource, SidebarComputerSource } from "./sidebar-model.js";

/**
 * Sidebar slice 1b building blocks shared by the lenses (sidebar-lens.ts) and the zones (sidebar-model.ts): the item
 * type, shelf placement, the many-chats rules and the row pushers. Pure.
 */

/** Many chats (requests/sidebar-option-a.md "t3code adoption"): Idle/Done chats preview 6 per shelf, "Show more"
 * opens up to 50 in place, then "N chats · Show all" opens the scope's Chats page. */
export const SIDEBAR_CHAT_PREVIEW = 6;
export const SIDEBAR_CHAT_EXPANDED = 50;
/** Idle/Done chats untouched this long leave the sidebar (never deleted; they stay on the Chats page). */
export const SIDEBAR_CHAT_RECENT_DAYS = 7;
export const DAY_MS = 86_400_000;
/** The projectId rows outside a project carry (row menus read it). */
export const LOOSE_PROJECT_ID = "__loose__";

export type Item =
  | {
      kind: "node"; key: string; computer: SidebarComputerSource; node: ForestItem; title: string; status: StudioStatusKind; updatedAt?: string | null;
      /** Computer lens: a swarm worker under its own computer links back to its coordinator. */
      linkTo?: { label: string; key: string };
    }
  | { kind: "chat"; key: string; chat: SidebarChatSource; title: string; status: StudioStatusKind; updatedAt?: string | null };

export interface Ctx {
  config: SidebarModelConfig;
  /** Scope pages keep their existing status sections and list ordering. */
  scopePage?: true;
  now: number;
  filter: string;
  collapsed: Readonly<Record<string, boolean>>;
  projectNames: Map<string, ReadonlyMap<string, string>>;
  /** Computer id → label (chips). */
  labels: ReadonlyMap<string, string>;
  /** Offline or unavailable computers: their rows are dimmed. */
  offline: ReadonlySet<string>;
  shelves: Map<Item, SidebarStatusShelf>;
  attention: Map<Item, EffectiveAttention>;
}

export interface Builder {
  rows: SidebarRow[];
  push: (row: SidebarRow) => boolean;
  capped: () => boolean;
}

export function builder(cap: number): Builder {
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

export function matches(filter: string, ...values: Array<string | undefined | null>): boolean {
  return values.some((value) => value?.toLowerCase().includes(filter));
}

/** The item narrowed to the search (a node keeps its matching children), or null. */
export function filterItem(ctx: Ctx, item: Item): Item | null {
  if (!ctx.filter) return item;
  if (item.kind === "chat") return matches(ctx.filter, item.title) ? item : null;
  const node = filterForest(item.node, ctx.filter);
  return node ? { ...item, node } : null;
}

function forestShelf(node: ForestItem): SidebarStatusShelf {
  let shelf = sidebarStatusShelf(node.status, node.node?.pr ?? node.terminal?.pr).shelf;
  for (const child of node.children) shelf = urgentShelf(shelf, forestShelf(child));
  return shelf;
}

/**
 * The folder an item is in, for folder grouping and names: the live folder when known, else the launch folder;
 * null when it has none (chats, agents with no terminal). Home-relative; "" is home.
 */
export function itemFolder(item: Item): string | null {
  if (item.kind !== "node") return null;
  const anchor = item.node.anchor;
  if (anchor?.currentFolder != null) return anchor.currentFolder;
  return typeof anchor?.cwd === "string" ? anchor.cwd : null;
}

/**
 * The shelf an item sits on. A node takes the most urgent shelf of its subtree, so a swarm stays together and still
 * surfaces a worker that needs you (Figma 97.2's "↳ back to its swarm" split is deferred).
 */
export function itemShelf(ctx: Ctx, item: Item): SidebarStatusShelf {
  const hit = ctx.shelves.get(item);
  if (hit) return hit;
  const shelf = item.kind === "chat" ? sidebarStatusShelf(item.status, item.chat.pr).shelf : forestShelf(item.node);
  ctx.shelves.set(item, shelf);
  return shelf;
}

const settled = (shelf: SidebarStatusShelf) => shelf === "idle" || shelf === "done";

function olderThan(ctx: Ctx, updatedAt: string | null | undefined, days: number): boolean {
  if (!updatedAt) return false;
  const at = Date.parse(updatedAt);
  return Number.isFinite(at) && ctx.now - at >= days * DAY_MS;
}

/** The attention status an item's shelf stands for (an open PR keeps the item's own status). */
function attentionStatus(ctx: Ctx, item: Item): AttentionItemFacts["status"] {
  const shelf = itemShelf(ctx, item);
  if (shelf === "needs-you") return item.status === "failed" ? "failed" : "needs-you";
  if (shelf === "working" || shelf === "idle" || shelf === "done") return shelf;
  return attentionStatusOf(item.status);
}

const itemPr = (item: Item) => (item.kind === "chat" ? item.chat.pr : item.node.node?.pr ?? item.node.terminal?.pr) ?? null;

/** The item's own lifecycle facts: an agent's, else its terminal's (the Inbox reads them the same way). */
export const itemLifecycle = (item: Item): SidebarLifecycleFacts | null =>
  (item.kind === "chat" ? item.chat.lifecycle : item.node.node?.lifecycle ?? item.node.terminal?.lifecycle) ?? null;

/**
 * t14m (idleShelfDays = 7, one auto-settle setting) and the attention store: `effectiveAttention` over the owner's
 * stored state (lifecycle facts). Archived and snoozed items leave Live; a done item settles on visit, a merged PR or
 * after `idleShelfDays` idle and leaves Live until newer activity. Idle (not done) items never settle; they stay on
 * their group's Idle shelf. A swarm reads its most urgent shelf, so a worker that needs you keeps it from settling.
 */
export function itemAttention(ctx: Ctx, item: Item): EffectiveAttention {
  const hit = ctx.attention.get(item);
  if (hit) return hit;
  const result = lifecycleAttention(itemLifecycle(item), { status: attentionStatus(ctx, item), updatedAt: sidebarAttentionActivityAt(ctx, item), pr: itemPr(item) },
    { nowMs: ctx.now, idleSettleDays: ctx.config.idleShelfDays });
  ctx.attention.set(item, result);
  return result;
}

/** Whether an item stays out of Live: archived, snoozed or settled. */
export function isShelved(ctx: Ctx, item: Item): boolean {
  const attention = itemAttention(ctx, item);
  return attention.archived || attention.snoozed || attention.settled;
}

/** Older keeps idle-settled items available without restoring other attention shelves. */
export function isHiddenFromSidebar(ctx: Ctx, item: Item): boolean {
  if (item.status === "done" && itemPr(item)?.state === "merged" && settled(itemShelf(ctx, item))) return true;
  const attention = itemAttention(ctx, item);
  return attention.archived || attention.snoozed || (attention.settled && attention.settledBy !== "idle");
}

function itemActivity(item: Item): { latest: number; allKnown: boolean } {
  let latest = Number.NEGATIVE_INFINITY;
  let allKnown = true;
  const add = (value: string | null | undefined) => {
    const time = value ? Date.parse(value) : NaN;
    if (Number.isFinite(time)) latest = Math.max(latest, time);
    else allKnown = false;
  };
  const visit = (node: ForestItem) => {
    if (node.kind !== "split" && node.kind !== "tab") add(node.updatedAt);
    node.children.forEach(visit);
  };
  if (item.kind === "node") visit(item.node);
  else add(item.updatedAt);
  return { latest, allKnown };
}

export function sidebarAttentionActivityAt(ctx: Ctx, item: Item): string | null | undefined {
  const reason = lifecycleAttentionState(itemLifecycle(item))?.settleReason;
  if (ctx.scopePage || (reason && reason !== "idle")) return item.updatedAt;
  const { latest, allKnown } = itemActivity(item);
  return allKnown && Number.isFinite(latest) ? new Date(latest).toISOString() : undefined;
}

function belongsUnderOlder(ctx: Ctx, item: Item, activity: ReturnType<typeof itemActivity>): boolean {
  return (item.status === "idle" || item.status === "done") && settled(itemShelf(ctx, item)) && activity.allKnown
    && Number.isFinite(activity.latest) && ctx.now - activity.latest >= ctx.config.idleShelfDays * DAY_MS;
}

export function rankItems(ctx: Ctx, items: readonly Item[]) {
  return items.map((item) => {
    const shelf = itemShelf(ctx, item);
    const priority = shelf === "needs-you" ? 0 : shelf === "working" || item.status === "working" ? 1 : 2;
    const activity = itemActivity(item);
    return { item, priority, latest: activity.latest, older: belongsUnderOlder(ctx, item, activity) };
  }).sort((a, b) => a.priority - b.priority || b.latest - a.latest);
}

/** A collapsed group's roll-up: one entry per item, at the item's shelf (a swarm counts once, at its most urgent). */
export function itemsRollup(ctx: Ctx, items: readonly Item[]): string | undefined {
  return sidebarRollup(items.map((item) => {
    const shelf = itemShelf(ctx, item);
    if (item.status === "failed") return { status: "failed" as const };
    if (shelf === "review") return { status: item.status, pr: { state: "open" as const } };
    return { status: SHELF_STATUS[shelf] };
  }));
}

const SHELF_STATUS: Record<Exclude<SidebarStatusShelf, "review">, StudioStatusKind> = { "needs-you": "needs-you", working: "working", idle: "idle", done: "done" };

/** An Idle/Done chat older than the recent window: it leaves the sidebar (pinned chats stay). */
export const isStaleChat = (ctx: Ctx, item: Item): boolean => item.kind === "chat" && settled(itemShelf(ctx, item)) && olderThan(ctx, item.updatedAt, SIDEBAR_CHAT_RECENT_DAYS);

/** Open state for a key: a search opens everything; otherwise a key in the collapse store flips the default. */
export function expandedFor(ctx: Ctx, key: string, collapsedByDefault: boolean): boolean {
  if (ctx.filter) return true;
  return collapsedByDefault ? Boolean(ctx.collapsed[key]) : !ctx.collapsed[key];
}

function rowContext(ctx: Ctx, computer: SidebarComputerSource): ForestRowContext {
  let projects = ctx.projectNames.get(computer.id);
  if (!projects) {
    projects = new Map(computer.projects.map((project) => [project.id, project.name]));
    ctx.projectNames.set(computer.id, projects);
  }
  return { looseProjectId: LOOSE_PROJECT_ID, projects };
}

/** Every computer an item's rows run on (a swarm can span several). */
export function itemComputers(item: Item, into: Set<string>): Set<string> {
  if (item.kind === "node") {
    const walk = (node: ForestItem) => { into.add(node.computerId); node.children.forEach(walk); };
    walk(item.node);
  }
  return into;
}

export interface PushOptions {
  /** The group spans 2+ computers: every terminal/agent row gets its computer chip. Chats have no computer. */
  chips: boolean;
  /** Space lens: other spaces holding the item ("+N"). */
  extraSpaces?: ReadonlyMap<string, number>;
  /** Many chats: the scope "Show all" opens, and how many chats the scope holds (all of them, not only recent). */
  chatScope?: SidebarChatScope;
  chatTotal?: number;
  settled?: true;
}

/** One item's rows at `depth`: a chat row, or a node with its children, with the span decorations. */
export function pushItem(ctx: Ctx, b: Builder, item: Item, depth: number, options: PushOptions): boolean {
  // An open PR on the item itself (not a child) marks its row with the PR glyph.
  const review = sidebarStatusShelf(item.status, itemPr(item)).shelf === "review";
  if (item.kind === "chat") {
    const { id, title, status, meta, ref, currentAction, git } = item.chat;
    return b.push({
      type: "chat", key: item.key, depth, chat: { id, title, status, ...(meta ? { meta } : {}), ...(ref ? { ref } : {}), ...(currentAction ? { currentAction } : {}), ...(git ? { git } : {}) }, pinned: false,
      ...(status === "failed" ? { failed: true as const } : {}), ...(review ? { review: true as const } : {}),
      ...(status === "done" && options.settled ? { settled: true as const } : {}),
    });
  }
  let top = true;
  const extraSpaces = options.extraSpaces?.get(item.key);
  const decorate = (row: SidebarRow): SidebarRow => {
    const isTop = top;
    top = false;
    if (row.type !== "session") return row;
    const extra: SidebarSpanDecoration = {};
    if (options.chips) extra.computerChip = ctx.labels.get(row.computerId) ?? row.computerId;
    if (row.session.status === "failed") extra.failed = true;
    if (row.session.status === "done" && options.settled) extra.settled = true;
    if (ctx.offline.has(row.computerId)) extra.offline = true;
    if (isTop && extraSpaces) extra.extraSpaces = extraSpaces;
    if (isTop && item.linkTo) extra.linkTo = item.linkTo;
    if (isTop && review) extra.review = true;
    return Object.keys(extra).length > 0 ? { ...row, ...extra } : row;
  };
  return pushForest((row) => b.push(decorate(row)), item.node, depth, { collapsed: ctx.collapsed, filtering: Boolean(ctx.filter), row: rowContext(ctx, item.computer) });
}

/**
 * A list of items at `depth`. Needs-you and running chats always show; Idle/Done chats preview 6, then "Show more"
 * (in place, up to 50), then "N chats · Show all" when the list has a scope.
 */
function pushCurrentList(ctx: Ctx, b: Builder, items: readonly Item[], depth: number, listKey: string, options: PushOptions): boolean {
  const capped = (item: Item) => item.kind === "chat" && settled(itemShelf(ctx, item));
  const cappedCount = items.filter(capped).length;
  const moreKey = `more:${listKey}`;
  const open = cappedCount > SIDEBAR_CHAT_PREVIEW && expandedFor(ctx, moreKey, true);
  const limit = open ? SIDEBAR_CHAT_EXPANDED : SIDEBAR_CHAT_PREVIEW;
  let seen = 0;
  for (const item of items) {
    if (capped(item)) {
      seen += 1;
      if (seen > limit) continue;
    }
    if (!pushItem(ctx, b, item, depth, options)) return false;
  }
  if (cappedCount <= SIDEBAR_CHAT_PREVIEW) return true;
  if (!b.push({ type: "more", key: moreKey, depth, expanded: open, hidden: cappedCount - SIDEBAR_CHAT_PREVIEW })) return false;
  if (open && options.chatScope) {
    return b.push({ type: "show-all", key: `all:${listKey}`, depth, total: Math.max(options.chatTotal ?? 0, cappedCount), scope: options.chatScope });
  }
  return true;
}

export function pushList(ctx: Ctx, b: Builder, items: readonly Item[], depth: number, listKey: string, options: PushOptions): boolean {
  if (ctx.scopePage) return pushCurrentList(ctx, b, items, depth, listKey, options);
  const current: Item[] = [];
  const older: Item[] = [];
  for (const entry of rankItems(ctx, items)) (entry.older ? older : current).push(entry.item);
  if (!pushCurrentList(ctx, b, current, depth, listKey, options)) return false;
  if (older.length === 0) return true;
  const key = `older:${listKey}`;
  const expanded = expandedFor(ctx, key, true);
  if (!b.push({ type: "group", group: "older", key, depth, label: `Older · ${older.length}`, collapsible: true, expanded })) return false;
  const settledOptions = { ...options, settled: true as const };
  return !expanded || older.every((item) => pushItem(ctx, b, item, depth + 1, settledOptions));
}

/** Then by: Folder: one sub-group per folder (first-seen order); items with no folder follow directly. */
function pushFolders(ctx: Ctx, b: Builder, items: readonly Item[], depth: number, groupKey: string, options: PushOptions): boolean {
  const folders = new Map<string, Item[]>();
  const loose: Item[] = [];
  for (const item of items) {
    const folder = itemFolder(item);
    if (folder === null) { loose.push(item); continue; }
    const label = sidebarFolderLabel(folder);
    const list = folders.get(label) ?? [];
    list.push(item);
    folders.set(label, list);
  }
  for (const [label, on] of folders) {
    const key = `${groupKey}|f:${label}`;
    const expanded = expandedFor(ctx, key, false);
    const rollup = expanded ? undefined : itemsRollup(ctx, on);
    if (!b.push({ type: "group", key, depth, group: "folder", label, count: on.length, collapsible: true, expanded, ...(rollup ? { rollup } : {}) })) return false;
    if (expanded && !pushList(ctx, b, on, depth + 1, key, options)) return false;
  }
  return pushList(ctx, b, loose, depth, `${groupKey}|f:`, options);
}

/** "~", "~/projects/x", or an absolute path as-is. */
export function sidebarFolderLabel(cwd: string | null | undefined): string {
  const trimmed = (cwd ?? "").trim().replace(/\/+$/, "");
  if (!trimmed || trimmed === "~") return "~";
  if (trimmed.startsWith("/") || trimmed.startsWith("~/")) return trimmed;
  return `~/${trimmed.replace(/^\.\//, "")}`;
}

/** A group's items, optionally grouped by folder. Legacy status grouping keeps one ordered list. */
export function pushBody(ctx: Ctx, b: Builder, items: readonly Item[], depth: number, groupKey: string, options: PushOptions & { then: SidebarThenBy }): boolean {
  if (options.then === "folder") return pushFolders(ctx, b, items, depth, groupKey, options);
  if (!ctx.scopePage || options.then !== "status") return pushList(ctx, b, items, depth, groupKey, options);
  for (const { id, label } of SIDEBAR_STATUS_SHELVES) {
    const on = items.filter((item) => itemShelf(ctx, item) === id);
    if (on.length === 0) continue;
    const key = `${groupKey}|${id}`;
    if (!b.push({ type: "group", key, depth, group: "shelf", shelf: id, label, count: on.length, collapsible: false, expanded: true })) return false;
    if (!pushCurrentList(ctx, b, on, depth + 1, key, options)) return false;
  }
  return true;
}

// ── Herdr (read-only; slice 2) ─────────────────────────────────────────────────────────────────────────────────

export interface HerdrPlace { session: string; spaceId: string; spaceName: string | null; tabId: string | null; tabName: string | null }

/** Where a node sits in Herdr (adopted terminal or discovered one), or null for an ordinary item. */
export function herdrPlace(item: Item): HerdrPlace | null {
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
export function herdrRank(computer: SidebarComputerSource): (session: string, spaceId: string) => number {
  const rank = new Map<string, number>();
  for (const session of computer.herdr?.sessions ?? []) {
    for (const terminal of session.terminals) {
      const key = `${session.session}\u0000${terminal.spaceId ?? "__none__"}`;
      if (!rank.has(key)) rank.set(key, rank.size);
    }
  }
  return (session, spaceId) => rank.get(`${session}\u0000${spaceId}`) ?? Number.MAX_SAFE_INTEGER;
}

export const herdrSessionLabel = (session: string) => `Herdr · ${session}`;
export const herdrSpaceLabel = (place: HerdrPlace) => place.spaceName ?? (place.spaceId === "__none__" ? "No space" : place.spaceId);

const PLAIN: PushOptions = { chips: false };

/** Items of one Herdr space, grouped by their native tab (items with no tab first). */
export function pushHerdrTabs(ctx: Ctx, b: Builder, parentKey: string, items: readonly Item[], depth: number): boolean {
  const loose = items.filter((item) => !herdrPlace(item)?.tabId);
  if (!pushList(ctx, b, loose, depth, parentKey, PLAIN)) return false;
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
    const expanded = expandedFor(ctx, key, false);
    if (!b.push({ type: "group", key, depth, group: "herdr-tab", label: tab.label, count: tab.items.length, collapsible: true, expanded })) return false;
    if (expanded && !pushList(ctx, b, tab.items, depth + 1, key, PLAIN)) return false;
  }
  return true;
}

/** Project, Folder and Computer lenses: one "Herdr · <session>" group per session, a sub-group per space, tabs kept. */
export function pushHerdrGroups(ctx: Ctx, b: Builder, computer: SidebarComputerSource, items: readonly Item[], depth: number, meta?: string): boolean {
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
    const sessionHit = !ctx.filter || matches(ctx.filter, herdrSessionLabel(session));
    const visible = ordered.map((space) => ({ ...space, items: sessionHit || matches(ctx.filter, herdrSpaceLabel(space.place)) ? space.items : space.items.flatMap((item) => filterItem(ctx, item) ?? []) }))
      .filter((space) => space.items.length > 0);
    if (visible.length === 0) continue;
    const expanded = expandedFor(ctx, key, false);
    const count = visible.reduce((sum, space) => sum + space.items.length, 0);
    if (!b.push({ type: "group", key, depth, group: "herdr", label: herdrSessionLabel(session), count, collapsible: true, expanded, computerId: computer.id, ...(meta ? { meta } : {}) })) return false;
    if (!expanded) continue;
    for (const space of visible) {
      const spaceKey = `g:hspace:${computer.id}:${session}:${space.place.spaceId}`;
      const open = expandedFor(ctx, spaceKey, false);
      if (!b.push({ type: "group", key: spaceKey, depth: depth + 1, group: "herdr-space", label: herdrSpaceLabel(space.place), count: space.items.length, collapsible: true, expanded: open, computerId: computer.id })) return false;
      if (open && !pushHerdrTabs(ctx, b, spaceKey, space.items, depth + 2)) return false;
    }
  }
  return true;
}
