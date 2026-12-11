import { studioSpaceComputerKey, StudioSpaceMapHerdrInputSchema, type StudioSpaceMapHerdrInput } from "@matrix-os/contracts/studio";
import { COMPUTER_COLORS, type ComputerColor } from "../computers/computer-identity.js";
import { relativeAge } from "./current-computer.js";
import type { SidebarGroupKind, SidebarSpaceColor, SidebarRow, SidebarScope, TreeComputer } from "./session-tree.js";
import { SIDEBAR_STATUS_SHELVES, type SidebarStatusShelf } from "./sidebar-shelves.js";
import {
  expandedFor, filterItem, herdrPlace, herdrRank, herdrSessionLabel, herdrSpaceLabel, itemComputers, itemFolder, itemShelf, itemsRollup, matches, pushBody, pushHerdrGroups, pushHerdrTabs,
  sidebarFolderLabel, type Builder, type Ctx, type Item, type PushOptions,
} from "./sidebar-items.js";
import type { SidebarComputerSource, SidebarSources } from "./sidebar-model.js";
import { sidebarLens } from "./sidebar-config.js";
import { pushWorkspaces, workspaceLabel, type WorkspaceItem } from "./sidebar-workspace.js";
import { forestSpaceIds } from "./sidebar-space-trees.js";

/**
 * Sidebar slice 1b lenses (requests/sidebar-option-a.md "MODEL v2"; Figma 97.2): the Live zone's groups for Group by
 * Space, Project, Computer, Status or Folder. Every item is placed once. Pure.
 *
 * Decisions:
 * - Space: user spaces, then Herdr spaces (per computer, Herdr's order), then repo-bound spaces (one per project name,
 *   across computers), then Unsorted. An item goes to its first space (user, Herdr, project) and carries "+N" for the
 *   rest. Chats go to their project's space, else Unsorted.
 * - Project (Hamed 14:4x: projects are folders; the config's `folder` is its alias): one group per project name across
 *   computers, then one group per other folder (named by the folder), Herdr session groups, then Unsorted (folder-less
 *   items and chats with no project). The live folder wins over the launch folder.
 * - Computer: one group per computer (an offline one stays, dimmed, with no shelves), its Herdr groups inside, then a
 *   "Chats" group: chats have no computer (Figma 97.2).
 * - Status: the shelves are the groups (Then by is off there).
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
  color?: SidebarSpaceColor;
  projectId?: string;
  shelf?: SidebarStatusShelf;
  meta?: string;
  /** Body is one Herdr space: native tabs, no shelves. */
  herdrTabs?: boolean;
  herdrMapping?: StudioSpaceMapHerdrInput;
  /** Computer lens: render as the computer row, with Herdr groups inside; shown even when empty. */
  computer?: SidebarComputerSource;
  herdrItems?: Item[];
  workspace?: boolean;
  shelves: boolean;
  worktrees?: boolean;
  /** All of the scope's chats (recent or not), for "N chats · Show all". */
  chatTotal: number;
  extraSpaces?: Map<string, number>;
  showEmpty?: boolean;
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

export const spaceColor = (spaceId: string): ComputerColor => COMPUTER_COLORS[hash(spaceId) % COMPUTER_COLORS.length]!;

export { sidebarFolderLabel };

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

function persistedSpaceGroups(sources: SidebarSources): Map<string, GroupSpec> {
  const groups = new Map<string, GroupSpec>();
  const computers = Object.entries(sources.ownerSpaces?.computers ?? {});
  for (const space of sources.ownerSpaces?.spaces ?? []) {
    const id = `user:${space.id}`;
    const placement = space.placement.kind === "computer" ? studioSpaceComputerKey(space.placement.computer) : null;
    const computerId = placement ? computers.find(([, computer]) => studioSpaceComputerKey(computer) === placement)?.[0] : undefined;
    groups.set(id, spec(`g:space:${id}`, "space", space.name, { kind: "space", id, computerId }, {
      color: space.color ?? spaceColor(id), showEmpty: true,
    }));
  }
  return groups;
}

function itemSpaceIds(item: Item): readonly string[] {
  if (item.kind === "chat") return item.chat.spaceIds ?? [];
  return forestSpaceIds(item.node);
}

function spaceLens(sources: SidebarSources, live: readonly Item[], allChats: readonly Item[], includeSecondary = false): LensGroups {
  const user = persistedSpaceGroups(sources);
  const ownerIds = new Set(sources.ownerSpaces?.spaces.map(({ id }) => id));
  const herdr = new Map<string, { spec: GroupSpec; order: [number, number] }>();
  const projects = new Map<string, GroupSpec>();
  const unsorted = unsortedSpec();
  unsorted.showEmpty = user.size > 0 && live.some((item) => itemSpaceIds(item).filter((id) => ownerIds.has(id)).length === 1);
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
    const group = herdr.get(id)!.spec;
    if (where && anchor?.incarnation && anchor.herdrSession === where.session && anchor.herdrSpaceId === where.spaceId && !group.herdrMapping) {
      const source = { kind: "herdr", computer: sources.ownerSpaces?.computers[computer.id], session: where.session, spaceId: where.spaceId };
      const mapping = StudioSpaceMapHerdrInputSchema.safeParse({ source, name: herdrSpaceLabel(where) });
      if (mapping.success) group.herdrMapping = mapping.data;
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
    for (const spaceId of itemSpaceIds(item)) {
      const id = `user:${spaceId}`;
      if (user.has(id) && !memberships.includes(id)) memberships.push(id);
    }
    const herdrId = herdrSpace(item.computer, computerIndex, item);
    if (herdrId) { register(herdrId, herdr.get(herdrId)!.spec); memberships.push(herdrId); }
    const name = projectName(sources, item.computer.id, anchor?.projectId);
    if (name) memberships.push(`proj:${name.toLowerCase()}`);
    place(all, memberships[0] ?? "unsorted", item, true);
    if (includeSecondary) for (const spaceId of memberships.slice(1)) place(all, spaceId, item, true);
    if (memberships.length > 1) extraSpaces.set(item.key, memberships.length - 1);
  }
  const liveChats = new Set(live);
  for (const chat of allChats) {
    const name = projectName(sources, chatComputer(sources, chat), chat.kind === "chat" ? chat.chat.projectId : undefined);
    const memberships = itemSpaceIds(chat).map((id) => `user:${id}`).filter((id) => user.has(id));
    if (name) memberships.push(`proj:${name.toLowerCase()}`);
    place(all, memberships[0] ?? "unsorted", chat, liveChats.has(chat));
    if (includeSecondary) for (const spaceId of memberships.slice(1)) place(all, spaceId, chat, liveChats.has(chat));
  }
  const herdrGroups = [...herdr.values()].sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1]).map((entry) => entry.spec);
  const groups = [...user.values(), ...herdrGroups, ...projects.values()];
  for (const group of [...groups, unsorted]) group.extraSpaces = extraSpaces;
  return { groups, herdr: [], unsorted };
}

/** The project whose root folder holds `folder` on that computer (the deepest root wins), by its group id. */
function containingProject(computer: SidebarComputerSource, folder: string): string | undefined {
  let best: { id: string; depth: number } | undefined;
  for (const project of computer.projects) {
    const root = project.folder;
    if (root == null) continue;
    const inside = root === "" || folder === root || folder.startsWith(`${root}/`);
    const depth = root === "" ? 0 : root.split("/").length;
    if (inside && (!best || depth > best.depth)) best = { id: project.name.toLowerCase(), depth };
  }
  return best?.id;
}

/**
 * Project lens (Hamed 14:4x: a project is its folder). An item goes to the project whose root holds its folder; with no
 * live folder it keeps its project; otherwise its folder forms a group named by the folder (~/code/x). Unsorted holds
 * only items with no folder and no project. The live folder wins over the launch folder (display only).
 */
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
  const folderGroup = (folder: string): string => {
    const label = sidebarFolderLabel(folder);
    const id = `\u0001folder:${label}`;
    if (!groups.has(id)) groups.set(id, spec(`g:folder:${label}`, "folder", label, { kind: "folder", id: label }));
    return id;
  };
  const herdr: Item[] = [];
  const liveSet = new Set(live);
  for (const item of live) {
    if (item.kind === "chat") continue;
    if (herdrPlace(item)) { herdr.push(item); continue; }
    const anchor = item.node.anchor;
    const name = projectName(sources, item.computer.id, anchor?.projectId);
    const folder = itemFolder(item);
    let id: string;
    if (anchor?.currentFolder != null) id = containingProject(item.computer, anchor.currentFolder) ?? folderGroup(anchor.currentFolder);
    else if (name) id = name.toLowerCase();
    else if (folder !== null) id = containingProject(item.computer, folder) ?? folderGroup(folder);
    else id = "\u0000unsorted";
    place(groups, id, item, true);
  }
  for (const chat of allChats) {
    const name = projectName(sources, chatComputer(sources, chat), chat.kind === "chat" ? chat.chat.projectId : undefined);
    place(groups, name ? name.toLowerCase() : "\u0000unsorted", chat, liveSet.has(chat));
  }
  groups.delete("\u0000unsorted");
  return { groups: [...groups.values()], herdr, unsorted };
}

const isOffline = (computer: SidebarComputerSource) => computer.connection === "offline" || computer.connection === "unavailable";

function computerLens(sources: SidebarSources, live: readonly Item[], allChats: readonly Item[], workspace = false): LensGroups {
  const groups = sources.computers.map((computer) => spec(`c:${computer.id}`, "project", computer.label, { kind: "computer", id: computer.id }, {
    computer, herdrItems: [], shelves: !isOffline(computer), workspace,
  }));
  const chats = chatsSpec();
  const liveSet = new Set(live);
  for (const item of live) {
    if (item.kind === "chat") continue;
    const group = groups.find((entry) => entry.computer?.id === item.computer.id);
    if (!group) continue;
    if (!workspace && herdrPlace(item)) group.herdrItems!.push(item);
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

export function lensGroups(ctx: Ctx, sources: SidebarSources, live: readonly Item[], allChats: readonly Item[], includeSecondary = false): LensGroups {
  switch (sidebarLens(ctx.config.groupBy)) {
    case "workspace": {
      const spaces = persistedSpaceGroups(sources);
      const assigned = new Set<string>();
      const extraSpaces = new Map<string, number>();
      const unsorted = unsortedSpec();
      for (const item of live) {
        const ids = itemSpaceIds(item).map((id) => `user:${id}`).filter((id) => spaces.has(id));
        if (ids.length === 0) continue;
        place(spaces, ids[0]!, item, true);
        assigned.add(item.key);
        if (ids.length === 1) unsorted.showEmpty = true;
        if (ids.length > 1) extraSpaces.set(item.key, ids.length - 1);
      }
      const layout = computerLens(sources, live.filter((item) => !assigned.has(item.key)), allChats.filter((item) => !assigned.has(item.key)), true);
      for (const group of spaces.values()) {
        group.shelves = false;
        group.extraSpaces = extraSpaces;
      }
      return { ...layout, groups: [...spaces.values(), ...layout.groups], unsorted: unsorted.showEmpty ? unsorted : layout.unsorted };
    }
    case "project": return projectLens(sources, live, allChats);
    case "computer": return computerLens(sources, live, allChats);
    case "status": return statusLens(ctx, live, allChats);
    default: return spaceLens(sources, live, allChats, includeSecondary);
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
  const then = group.shelves ? ctx.config.thenBy : "none";
  if (!group.worktrees) return pushBody(ctx, b, items, 1, group.key, { ...options, then });
  const { direct, worktrees } = worktreeSplit(items);
  if (!pushBody(ctx, b, direct, 1, group.key, { ...options, then })) return false;
  for (const worktree of worktrees) {
    const key = `${group.key}|wt:${worktree.computerId}:${worktree.checkout}`;
    const expanded = expandedFor(ctx, key, false);
    const meta = options.chips ? ctx.labels.get(worktree.computerId) : undefined;
    const rollup = expanded ? undefined : itemsRollup(ctx, worktree.items);
    if (!b.push({
      type: "group", key, depth: 1, group: "worktree", label: worktree.checkout, count: worktree.items.length, collapsible: true, expanded, computerId: worktree.computerId,
      ...(meta ? { meta } : {}), ...(rollup ? { rollup } : {}),
    })) return false;
    if (expanded && !pushBody(ctx, b, worktree.items, 2, key, { ...options, then })) return false;
  }
  return true;
}

/** Renders one lens group: its header (no count badge; ↗ scope), then its body when open. */
export function pushGroup(ctx: Ctx, b: Builder, group: GroupSpec): boolean {
  const hit = !ctx.filter || matches(ctx.filter, group.label);
  const items = hit ? group.items : group.items.flatMap((item) => group.workspace && item.kind === "node" && matches(ctx.filter, workspaceLabel(item))
    ? [item]
    : filterItem(ctx, item) ?? []);
  const herdrItems = group.herdrItems ?? [];
  const herdrShown = hit ? herdrItems : herdrItems.flatMap((item) => filterItem(ctx, item) ?? []);
  if (items.length === 0 && herdrShown.length === 0 && !((group.computer || group.showEmpty) && hit)) return true;
  const computers = new Set<string>();
  for (const item of items) itemComputers(item, computers);
  const chips = computers.size >= 2;
  const expanded = expandedFor(ctx, group.key, false);
  const only = computers.size === 1 ? [...computers][0] : undefined;
  // ui-review: a collapsed header names what it hides ("1 needs you, 3 working"); no visible badge (14:3x).
  const rollup = expanded ? undefined : itemsRollup(ctx, [...items, ...herdrShown]);
  let header: SidebarRow;
  if (group.computer) {
    const computer = group.computer;
    const running = computer.terminals.filter((t) => t.status === "working" || t.status === "needs-you").length;
    header = {
      type: "computer", key: group.key, depth: 0, computer: treeComputer(computer), running, meta: computerHeaderMeta(computer, ctx.now), expanded, scope: group.scope,
      ...(isOffline(computer) ? { dimmed: true } : {}), ...(rollup ? { rollup } : {}),
    };
  } else {
    const meta = chips && (group.group === "project" || group.projectId) ? `${computers.size} computers` : group.meta;
    header = {
      type: "group", key: group.key, depth: 0, group: group.group, label: group.label, collapsible: true, expanded, scope: group.scope,
      ...(meta ? { meta } : {}), ...(only ? { computerId: only } : group.scope.computerId ? { computerId: group.scope.computerId } : {}),
      ...(group.projectId ? { projectId: group.projectId } : {}), ...(group.color ? { color: group.color } : {}), ...(group.shelf ? { shelf: group.shelf } : {}),
      ...(rollup ? { rollup } : {}),
    };
  }
  if (!b.push(header)) return false;
  if (!expanded) return true;
  const options: PushOptions = {
    chips, ...(group.extraSpaces ? { extraSpaces: group.extraSpaces } : {}),
    chatScope: { scopeKind: group.scope.kind, scopeId: group.scope.id }, chatTotal: group.chatTotal,
  };
  if (group.herdrTabs) return pushHerdrTabs(ctx, b, group.key, items, 1);
  if (group.workspace) return pushWorkspaces(ctx, b, group.key, items.filter((item): item is WorkspaceItem => item.kind === "node"), group.shelves ? ctx.config.thenBy : "none");
  if (!pushGroupBody(ctx, b, group, items, options)) return false;
  if (group.computer && herdrItems.length > 0) {
    return pushHerdrGroups({ ...ctx, filter: hit ? "" : ctx.filter }, b, group.computer, herdrItems, 1);
  }
  return true;
}
