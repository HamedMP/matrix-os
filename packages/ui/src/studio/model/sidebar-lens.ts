import { COMPUTER_COLORS, type ComputerColor } from "../computers/computer-identity.js";
import { relativeAge } from "./current-computer.js";
import type { SidebarGroupKind, SidebarRow, SidebarScope, TreeComputer } from "./session-tree.js";
import { SIDEBAR_STATUS_SHELVES, type SidebarStatusShelf } from "./sidebar-shelves.js";
import {
  expandedFor, filterItem, herdrPlace, herdrRank, herdrSessionLabel, herdrSpaceLabel, itemComputers, itemShelf, matches, pushBody, pushHerdrGroups, pushHerdrTabs,
  type Builder, type Ctx, type Item, type PushOptions,
} from "./sidebar-items.js";
import type { SidebarComputerSource, SidebarSources } from "./sidebar-model.js";

/**
 * Sidebar slice 1b lenses (requests/sidebar-option-a.md "MODEL v2"; Figma 97.2): the Live zone's groups for Group by
 * Space, Project, Computer, Status or Folder. Every item is placed once. Pure.
 *
 * Decisions:
 * - Space: user spaces, then Herdr spaces (per computer, Herdr's order), then repo-bound spaces (one per project name,
 *   across computers), then Unsorted. An item goes to its first space (user, Herdr, project) and carries "+N" for the
 *   rest. Chats go to their project's space, else Unsorted.
 * - Project: one group per project name across computers, Herdr session groups, then Unsorted (chats included).
 * - Computer: one group per computer (an offline one stays, dimmed, with no shelves), its Herdr groups inside, then a
 *   "Chats" group: chats have no computer (Figma 97.2).
 * - Status: the shelves are the groups. Folder: by launch folder (display only), Herdr groups, then Chats.
 * - A project group (or repo-bound space) splits a computer's items into worktree sub-groups when that computer runs
 *   2+ checkouts of the project; the main checkout's items stay direct.
 * - Herdr spaces and groups keep Herdr's native tabs and get no status shelves (read-only inventory).
 */

export interface GroupSpec {
  key: string;
  group: SidebarGroupKind;
  label: string;
  items: Item[];
  scope: SidebarScope;
  color?: ComputerColor;
  projectId?: string;
  shelf?: SidebarStatusShelf;
  meta?: string;
  /** Body is one Herdr space: native tabs, no shelves. */
  herdrTabs?: boolean;
  /** Computer lens: render as the computer row, with Herdr groups inside; shown even when empty. */
  computer?: SidebarComputerSource;
  herdrItems?: Item[];
  shelves: boolean;
  worktrees?: boolean;
  /** All of the scope's chats (recent or not), for "N chats · Show all". */
  chatTotal: number;
  extraSpaces?: Map<string, number>;
}

export interface LensGroups {
  groups: GroupSpec[];
  /** Project and Folder lenses: Herdr session groups after the groups, before Unsorted. */
  herdr: Item[];
  unsorted: GroupSpec | null;
}

function hash(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const spaceColor = (spaceId: string): ComputerColor => COMPUTER_COLORS[hash(spaceId) % COMPUTER_COLORS.length]!;

/** "~", "~/projects/x", or an absolute path as-is. */
export function sidebarFolderLabel(cwd: string | null | undefined): string {
  const trimmed = (cwd ?? "").trim().replace(/\/+$/, "");
  if (!trimmed || trimmed === "~") return "~";
  if (trimmed.startsWith("/") || trimmed.startsWith("~/")) return trimmed;
  return `~/${trimmed.replace(/^\.\//, "")}`;
}

const spec = (key: string, group: SidebarGroupKind, label: string, scope: SidebarScope, extra: Partial<GroupSpec> = {}): GroupSpec =>
  ({ key, group, label, scope, items: [], shelves: true, chatTotal: 0, ...extra });

const unsortedSpec = () => spec("g:unsorted", "unsorted", "Unsorted", { kind: "unsorted", id: "unsorted" });
const chatsSpec = () => spec("g:chats", "chats", "Chats", { kind: "chats", id: "all" }, { meta: "no computer" });

function projectName(sources: SidebarSources, computerId: string | undefined, projectId: string | null | undefined): string | undefined {
  if (!computerId || !projectId) return undefined;
  return sources.computers.find((computer) => computer.id === computerId)?.projects.find((project) => project.id === projectId)?.name;
}

const chatComputer = (sources: SidebarSources, item: Item) => (item.kind === "chat" ? item.chat.computerId ?? sources.computers[0]?.id : undefined);

/** Places live items and counts every chat (recent or not) into the group it belongs to. */
function place(groups: Map<string, GroupSpec>, key: string, item: Item, live: boolean): void {
  const target = groups.get(key);
  if (!target) return;
  if (live) target.items.push(item);
  if (item.kind === "chat") target.chatTotal += 1;
}

function spaceLens(sources: SidebarSources, live: readonly Item[], allChats: readonly Item[]): LensGroups {
  const user = new Map<string, GroupSpec>();
  const herdr = new Map<string, { spec: GroupSpec; order: [number, number] }>();
  const projects = new Map<string, GroupSpec>();
  const unsorted = unsortedSpec();
  sources.computers.forEach((computer) => {
    for (const space of (computer.spaces ?? []).slice(0, 200)) {
      const id = `user:${space.id}`;
      if (!user.has(id)) user.set(id, spec(`g:space:${id}`, "space", space.name, { kind: "space", id }, { color: space.color ?? spaceColor(id), ...(space.repo ? { meta: space.repo } : {}) }));
    }
    for (const project of computer.projects) {
      const id = `proj:${project.name.toLowerCase()}`;
      if (!projects.has(id)) projects.set(id, spec(`g:space:${id}`, "space", project.name, { kind: "space", id }, { color: spaceColor(id), projectId: project.id, worktrees: true }));
    }
  });
  const herdrSpace = (computer: SidebarComputerSource, computerIndex: number, item: Item): string | null => {
    const where = herdrPlace(item);
    const anchor = item.kind === "node" ? item.node.anchor : null;
    if (!where && !anchor?.herdrSpace) return null;
    const id = where ? `herdr:${computer.id}:${where.session}:${where.spaceId}` : `herdr:${computer.id}:${anchor!.herdrSpace}`;
    if (!herdr.has(id)) {
      const label = where ? `${herdrSessionLabel(where.session)} › ${herdrSpaceLabel(where)}` : anchor!.herdrSpace!;
      const order: [number, number] = [computerIndex, where ? herdrRank(computer)(where.session, where.spaceId) : Number.MAX_SAFE_INTEGER];
      herdr.set(id, { spec: spec(`g:space:${id}`, "space", label, { kind: "space", id, computerId: computer.id }, { color: spaceColor(id), herdrTabs: true, shelves: false }), order });
    }
    return id;
  };
  const extraSpaces = new Map<string, number>();
  const all = new Map<string, GroupSpec>();
  const register = (id: string, group: GroupSpec) => all.set(id, group);
  user.forEach((group, id) => register(id, group));
  projects.forEach((group, id) => register(id, group));
  register("unsorted", unsorted);
  for (const item of live) {
    if (item.kind === "chat") continue;
    const computerIndex = sources.computers.findIndex((computer) => computer.id === item.computer.id);
    const anchor = item.node.anchor;
    const memberships: string[] = [];
    for (const spaceId of anchor?.spaceIds ?? (anchor?.spaceId ? [anchor.spaceId] : [])) {
      const id = `user:${spaceId}`;
      if (user.has(id) && !memberships.includes(id)) memberships.push(id);
    }
    const herdrId = herdrSpace(item.computer, computerIndex, item);
    if (herdrId) { register(herdrId, herdr.get(herdrId)!.spec); memberships.push(herdrId); }
    const name = projectName(sources, item.computer.id, anchor?.projectId);
    if (name) memberships.push(`proj:${name.toLowerCase()}`);
    place(all, memberships[0] ?? "unsorted", item, true);
    if (memberships.length > 1) extraSpaces.set(item.key, memberships.length - 1);
  }
  const liveChats = new Set(live);
  for (const chat of allChats) {
    const name = projectName(sources, chatComputer(sources, chat), chat.kind === "chat" ? chat.chat.projectId : undefined);
    place(all, name ? `proj:${name.toLowerCase()}` : "unsorted", chat, liveChats.has(chat));
  }
  const herdrGroups = [...herdr.values()].sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1]).map((entry) => entry.spec);
  const groups = [...user.values(), ...herdrGroups, ...projects.values()];
  for (const group of [...groups, unsorted]) group.extraSpaces = extraSpaces;
  return { groups, herdr: [], unsorted };
}

function projectLens(sources: SidebarSources, live: readonly Item[], allChats: readonly Item[]): LensGroups {
  const groups = new Map<string, GroupSpec>();
  for (const computer of sources.computers) {
    for (const project of computer.projects) {
      const id = project.name.toLowerCase();
      if (!groups.has(id)) groups.set(id, spec(`g:project:${id}`, "project", project.name, { kind: "project", id: project.id }, { projectId: project.id, worktrees: true }));
    }
  }
  const unsorted = unsortedSpec();
  groups.set("\u0000unsorted", unsorted);
  const herdr: Item[] = [];
  const liveSet = new Set(live);
  for (const item of live) {
    if (item.kind === "chat") continue;
    if (herdrPlace(item)) { herdr.push(item); continue; }
    const name = projectName(sources, item.computer.id, item.node.anchor?.projectId);
    place(groups, name ? name.toLowerCase() : "\u0000unsorted", item, true);
  }
  for (const chat of allChats) {
    const name = projectName(sources, chatComputer(sources, chat), chat.kind === "chat" ? chat.chat.projectId : undefined);
    place(groups, name ? name.toLowerCase() : "\u0000unsorted", chat, liveSet.has(chat));
  }
  groups.delete("\u0000unsorted");
  return { groups: [...groups.values()], herdr, unsorted };
}

const isOffline = (computer: SidebarComputerSource) => computer.connection === "offline" || computer.connection === "unavailable";

function computerLens(sources: SidebarSources, live: readonly Item[], allChats: readonly Item[]): LensGroups {
  const groups = sources.computers.map((computer) => spec(`c:${computer.id}`, "project", computer.label, { kind: "computer", id: computer.id }, {
    computer, herdrItems: [], shelves: !isOffline(computer),
  }));
  const chats = chatsSpec();
  const liveSet = new Set(live);
  for (const item of live) {
    if (item.kind === "chat") continue;
    const group = groups.find((entry) => entry.computer?.id === item.computer.id);
    if (!group) continue;
    if (herdrPlace(item)) group.herdrItems!.push(item);
    else group.items.push(item);
  }
  for (const chat of allChats) {
    if (liveSet.has(chat)) chats.items.push(chat);
    chats.chatTotal += 1;
  }
  return { groups: [...groups, chats], herdr: [], unsorted: null };
}

function statusLens(ctx: Ctx, live: readonly Item[], allChats: readonly Item[]): LensGroups {
  const groups = new Map<string, GroupSpec>(SIDEBAR_STATUS_SHELVES.map(({ id, label }) => [id, spec(`g:status:${id}`, "status", label, { kind: "status", id }, { shelf: id, shelves: false })]));
  const liveSet = new Set(live);
  for (const item of live) if (item.kind === "node") place(groups, itemShelf(ctx, item), item, true);
  for (const chat of allChats) place(groups, itemShelf(ctx, chat), chat, liveSet.has(chat));
  return { groups: [...groups.values()], herdr: [], unsorted: null };
}

function folderLens(live: readonly Item[], allChats: readonly Item[]): LensGroups {
  const groups = new Map<string, GroupSpec>();
  const herdr: Item[] = [];
  for (const item of live) {
    if (item.kind === "chat") continue;
    if (herdrPlace(item)) { herdr.push(item); continue; }
    const label = sidebarFolderLabel(item.node.anchor?.cwd);
    if (!groups.has(label)) groups.set(label, spec(`g:folder:${label}`, "folder", label, { kind: "folder", id: label }));
    groups.get(label)!.items.push(item);
  }
  const chats = chatsSpec();
  delete chats.meta;
  const liveSet = new Set(live);
  for (const chat of allChats) {
    if (liveSet.has(chat)) chats.items.push(chat);
    chats.chatTotal += 1;
  }
  return { groups: [...groups.values(), chats], herdr, unsorted: null };
}

export function lensGroups(ctx: Ctx, sources: SidebarSources, live: readonly Item[], allChats: readonly Item[]): LensGroups {
  switch (ctx.config.groupBy) {
    case "project": return projectLens(sources, live, allChats);
    case "computer": return computerLens(sources, live, allChats);
    case "status": return statusLens(ctx, live, allChats);
    case "folder": return folderLens(live, allChats);
    default: return spaceLens(sources, live, allChats);
  }
}

function treeComputer(computer: SidebarComputerSource): TreeComputer {
  return { id: computer.id, label: computer.label, kind: computer.kind, connection: computer.connection, ...(computer.meta ? { meta: computer.meta } : {}), ...(computer.stale ? { stale: true } : {}), projects: [] };
}

/** Computer lens header meta: its connection word, or an offline computer's last-seen time. No running count. */
function computerHeaderMeta(computer: SidebarComputerSource, now: number): string {
  if (isOffline(computer)) {
    const seen = computer.lastSeen ? relativeAge(computer.lastSeen, now) : undefined;
    return seen ? `seen ${seen} ago` : computer.meta ?? "offline";
  }
  return computer.meta ?? "";
}

/** Splits a project group's items into the direct ones and worktree sub-groups (a computer with 2+ checkouts). */
function worktreeSplit(items: readonly Item[]): { direct: Item[]; worktrees: Array<{ computerId: string; checkout: string; items: Item[] }> } {
  const checkouts = new Map<string, Set<string>>();
  for (const item of items) {
    if (item.kind !== "node") continue;
    const set = checkouts.get(item.computer.id) ?? new Set<string>();
    set.add(item.node.anchor?.checkout ?? "");
    checkouts.set(item.computer.id, set);
  }
  const direct: Item[] = [];
  const worktrees = new Map<string, { computerId: string; checkout: string; items: Item[] }>();
  for (const item of items) {
    const checkout = item.kind === "node" ? item.node.anchor?.checkout ?? "" : "";
    if (item.kind !== "node" || !checkout || (checkouts.get(item.computer.id)?.size ?? 0) < 2) { direct.push(item); continue; }
    const id = `${item.computer.id}\u0000${checkout}`;
    const entry = worktrees.get(id) ?? { computerId: item.computer.id, checkout, items: [] };
    entry.items.push(item);
    worktrees.set(id, entry);
  }
  return { direct, worktrees: [...worktrees.values()] };
}

function pushGroupBody(ctx: Ctx, b: Builder, group: GroupSpec, items: readonly Item[], options: PushOptions): boolean {
  const shelves = ctx.config.thenBy === "status" && group.shelves;
  if (!group.worktrees) return pushBody(ctx, b, items, 1, group.key, { ...options, shelves });
  const { direct, worktrees } = worktreeSplit(items);
  if (!pushBody(ctx, b, direct, 1, group.key, { ...options, shelves })) return false;
  for (const worktree of worktrees) {
    const key = `${group.key}|wt:${worktree.computerId}:${worktree.checkout}`;
    const expanded = expandedFor(ctx, key, false);
    const meta = options.chips ? ctx.labels.get(worktree.computerId) : undefined;
    if (!b.push({ type: "group", key, depth: 1, group: "worktree", label: worktree.checkout, count: worktree.items.length, collapsible: true, expanded, computerId: worktree.computerId, ...(meta ? { meta } : {}) })) return false;
    if (expanded && !pushBody(ctx, b, worktree.items, 2, key, { ...options, shelves })) return false;
  }
  return true;
}

/** Renders one lens group: its header (no count badge; ↗ scope), then its body when open. */
export function pushGroup(ctx: Ctx, b: Builder, group: GroupSpec): boolean {
  const hit = !ctx.filter || matches(ctx.filter, group.label);
  const items = hit ? group.items : group.items.flatMap((item) => filterItem(ctx, item) ?? []);
  const herdrItems = group.herdrItems ?? [];
  const herdrShown = hit ? herdrItems : herdrItems.flatMap((item) => filterItem(ctx, item) ?? []);
  if (items.length === 0 && herdrShown.length === 0 && !(group.computer && hit)) return true;
  const computers = new Set<string>();
  for (const item of items) itemComputers(item, computers);
  const chips = computers.size >= 2;
  const expanded = expandedFor(ctx, group.key, false);
  const only = computers.size === 1 ? [...computers][0] : undefined;
  let header: SidebarRow;
  if (group.computer) {
    const computer = group.computer;
    const running = computer.terminals.filter((t) => t.status === "working" || t.status === "needs-you").length;
    header = {
      type: "computer", key: group.key, depth: 0, computer: treeComputer(computer), running, meta: computerHeaderMeta(computer, ctx.now), expanded, scope: group.scope,
      ...(isOffline(computer) ? { dimmed: true } : {}),
    };
  } else {
    const meta = chips && (group.group === "project" || group.projectId) ? `${computers.size} computers` : group.meta;
    header = {
      type: "group", key: group.key, depth: 0, group: group.group, label: group.label, collapsible: true, expanded, scope: group.scope,
      ...(meta ? { meta } : {}), ...(only ? { computerId: only } : group.scope.computerId ? { computerId: group.scope.computerId } : {}),
      ...(group.projectId ? { projectId: group.projectId } : {}), ...(group.color ? { color: group.color } : {}), ...(group.shelf ? { shelf: group.shelf } : {}),
    };
  }
  if (!b.push(header)) return false;
  if (!expanded) return true;
  const options: PushOptions = {
    chips, ...(group.extraSpaces ? { extraSpaces: group.extraSpaces } : {}),
    chatScope: { scopeKind: group.scope.kind, scopeId: group.scope.id }, chatTotal: group.chatTotal,
  };
  if (group.herdrTabs) return pushHerdrTabs(ctx, b, group.key, items, 1);
  if (!pushGroupBody(ctx, b, group, items, options)) return false;
  if (group.computer && herdrItems.length > 0) {
    return pushHerdrGroups({ ...ctx, filter: hit ? "" : ctx.filter }, b, group.computer, herdrItems, 1);
  }
  return true;
}
