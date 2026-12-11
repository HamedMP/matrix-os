import { studioSpaceComputerKey, studioSpaceIntakeRules, type StudioSpace, type StudioSpaceMapHerdrInput } from "@matrix-os/contracts/studio";
import type { AttentionItemRef } from "@matrix-os/contracts/studio";
import type { StudioComputerIconKind } from "../icon-map.js";
import type { MachineConnection } from "../primitives/primitive-model.js";
import { relativeAge } from "./current-computer.js";
import type { SidebarSpaceColor, SidebarRow } from "./session-tree.js";
import { sidebarPinnedScopes, type SidebarGroupBy, type SidebarModelConfig } from "./sidebar-config.js";
import { builder, isShelved, isStaleChat, itemComputers, itemLifecycle, itemShelf, type Ctx, type Item } from "./sidebar-items.js";
import { lensGroups, pushGroup, sidebarFolderLabel, type GroupSpec } from "./sidebar-lens.js";
import type { ForestItem } from "./sidebar-forest.js";
import { sidebarItems, sidebarSpaceId, type SidebarSources } from "./sidebar-model.js";
import { primarySpaceItems, scopedSpaceNodes } from "./sidebar-space-trees.js";

/**
 * Sidebar slice 5 (fid-shell; requests/sidebar-option-a.md "MODEL v2", Figma 97.3 space page, 97.5 computer page): the
 * models of the scoped pages a group header's ↗ opens. Built from the SAME sources, items and lens groups as the sidebar
 * (`sidebarItems`, `lensGroups`, `pushGroup`), so a page lists exactly what its sidebar group holds, with the same Then
 * by Status shelves, span chips, "+N" and "↳" links. Pure. Facts no source reports yet (CPU, memory, disk, uptime, open
 * ports) stay typed `null` slots: never a made-up number.
 */

/** Rows a page renders at most (a runaway list stops here, like the sidebar's cap). */
const PAGE_ROW_CAP = 500;

const fnv = (value: string, seed: number): string => {
  let h = seed >>> 0;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
};

/**
 * A scope id as a builtin tab param: a readable slug plus a 64-bit hash (`proj-matrix-os-1a2b…`). Tab params allow only
 * slugs and UUIDs, and space ids carry ':' and spaces; the page resolves the token against the same sources.
 */
export function studioScopeToken(id: string): string {
  const slug = id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 48).replace(/-+$/, "");
  const hash = `${fnv(id, 0x811c9dc5)}${fnv(id, 0x9e3779b9)}`;
  return slug ? `${slug}-${hash}` : hash;
}

/** "1 item", "3 computers": the pages' counted nouns. */
export const scopePlural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

const matchesScope =(id: string, match: string) => id === match || studioScopeToken(id) === match;

/** The rows a page shows for one lens group, and the attention item behind each top row. */
export interface ScopePageRows {
  /** The scoped page's section headings, nested rows and "Show more". */
  rows: SidebarRow[];
  /** Top item row key → its owner-scoped attention item (snooze, archive); absent without an attention store. */
  attention: Readonly<Record<string, AttentionItemRef>>;
  capped: boolean;
}

export interface ScopePageState {
  /** The page's own collapse store ("Show more" keys); never the sidebar's, so a collapsed sidebar group still lists. */
  collapsed?: Readonly<Record<string, boolean>>;
}

function pageLens(config: SidebarModelConfig, sources: SidebarSources, groupBy: SidebarGroupBy, state: ScopePageState) {
  const { ctx: shared, nodes, chats } = sidebarItems({ ...config, groupBy, thenBy: "status" }, sources, { collapsed: state.collapsed ?? {} });
  const ctx: Ctx = { ...shared, scopePage: true };
  const allItems = [...nodes, ...chats];
  const placed = groupBy === "space" ? primarySpaceItems(sources, allItems, (item) => !isShelved(ctx, item)) : allItems;
  const live = placed.filter((item) => !isStaleChat(ctx, item) && !isShelved(ctx, item));
  return { ctx, nodes, lens: lensGroups(ctx, sources, live, chats, groupBy === "space") };
}

function groupRows(ctx: Ctx, group: GroupSpec): ScopePageRows {
  const b = builder(PAGE_ROW_CAP + 1);
  pushGroup(ctx, b, group);
  const attention: Record<string, AttentionItemRef> = {};
  for (const item of group.items) {
    const ref = itemLifecycle(item)?.item;
    if (ref) attention[item.key] = ref;
  }
  // Drop the group's own header: the page header stands for it.
  return { rows: b.rows.slice(1), attention, capped: b.capped() };
}

const computersOf = (items: readonly Item[]) => {
  const set = new Set<string>();
  for (const item of items) itemComputers(item, set);
  return set;
};

// ── Space page (Figma 97.3) ─────────────────────────────────────────────────────────────────────────────────────────

export type SpacePageKind = "project" | "herdr" | "user";

/** How items get into a space (97.3): only rules that exist today; manual moves arrive with WS-1 user spaces. */
export interface SpaceIntakeRule { id: "repo-rule" | "herdr" | "by-hand"; label: string; detail: string }

export interface SpaceLinkedProject {
  name: string;
  projectId: string;
  /** Computers holding a checkout of it. */
  computers: number;
  /** Its root folder on the first computer that reports one: the project (folder) page opens there. */
  folder?: { computerId: string; path: string };
  branch?: string;
}

export interface SpacePageModel extends ScopePageRows {
  id: string;
  kind: SpacePageKind;
  label: string;
  color?: SidebarSpaceColor;
  /** "Space · 7 items on 3 computers · bound to matrix-os". */
  facts: { items: number; computers: number; boundTo?: string };
  linkedProject: SpaceLinkedProject | null;
  herdrMapping?: StudioSpaceMapHerdrInput;
  intake: SpaceIntakeRule[];
  /** What the space's settings are today; editing them arrives with WS-1 user spaces. */
  settings: { kind: string; color?: SidebarSpaceColor; computers: string; pinned: boolean };
}

const SPACE_KIND_LABEL: Record<SpacePageKind, string> = { project: "Project space", herdr: "Herdr space", user: "Your space" };

function spaceKind(id: string): SpacePageKind {
  if (id.startsWith("proj:")) return "project";
  if (id.startsWith("herdr:")) return "herdr";
  return "user";
}

function linkedProject(sources: SidebarSources, name: string): SpaceLinkedProject | null {
  const lower = name.toLowerCase();
  const holders = sources.computers.flatMap((computer) => computer.projects.filter((project) => project.name.toLowerCase() === lower).map((project) => ({ computer, project })));
  const first = holders[0];
  if (!first) return null;
  const rooted = holders.find((entry) => entry.project.folder != null);
  const branch = holders.find((entry) => entry.project.branch)?.project.branch;
  return {
    name: first.project.name, projectId: first.project.id, computers: new Set(holders.map((entry) => entry.computer.id)).size,
    ...(rooted ? { folder: { computerId: rooted.computer.id, path: rooted.project.folder! } } : {}),
    ...(branch ? { branch } : {}),
  };
}

function spaceIntake(kind: SpacePageKind, group: GroupSpec, sources: SidebarSources, project: SpaceLinkedProject | null, repo: string | undefined): SpaceIntakeRule[] {
  if (kind === "herdr") {
    const computer = sources.computers.find((entry) => entry.id === group.scope.computerId)?.label ?? group.scope.computerId ?? "";
    const space = group.label.split(" › ").at(-1) ?? group.label;
    return [{ id: "herdr", label: "Adopted from Herdr", detail: `Herdr space "${space}" on ${computer}` }];
  }
  const rules: SpaceIntakeRule[] = [];
  if (project) {
    const where = project.folder ? `started in ${sidebarFolderLabel(project.folder.path)}` : `in the ${project.name} project`;
    rules.push({ id: "repo-rule", label: "Repo rule", detail: `New terminals ${where}, on any computer` });
  } else if (repo) {
    rules.push({ id: "repo-rule", label: "Repo rule", detail: `New terminals in ${repo}, on any computer` });
  }
  if (kind === "user") rules.push({ id: "by-hand", label: "Added by hand", detail: "Terminals, agents and chats you move into this space" });
  return rules;
}

function persistedSpaceProject(space: StudioSpace, sources: SidebarSources): SpaceLinkedProject | null {
  const linked = space.linkedProject;
  if (!linked) return null;
  const { computer, path } = linked.folder;
  const key = studioSpaceComputerKey(computer);
  const computerId = Object.entries(sources.ownerSpaces?.computers ?? {}).find(([, candidate]) => studioSpaceComputerKey(candidate) === key)?.[0];
  const project = sources.computers.find((entry) => entry.id === computerId)?.projects.find((entry) => entry.folder === path);
  const name = project?.name ?? (path.split("/").filter(Boolean).at(-1) || "Home");
  return { name, projectId: project?.id ?? space.id, computers: computerId ? 1 : 0,
    ...(computerId ? { folder: { computerId, path } } : {}), ...(project?.branch ? { branch: project.branch } : {}) };
}

function persistedSpaceIntake(space: StudioSpace): SpaceIntakeRule[] {
  return studioSpaceIntakeRules(space).map((id) => {
    if (id === "repo-rule") {
      const linked = space.linkedProject!;
      const location = linked.repoKey ?? sidebarFolderLabel(linked.folder.path);
      return { id, label: "Repo rule", detail: `New terminals started in ${location}${linked.repoKey ? ", on any computer" : ""}` };
    }
    if (id === "herdr" && space.source.kind === "herdr") return { id, label: "Adopted from Herdr", detail: space.source.session };
    return { id, label: "Added by hand", detail: "Terminals, agents and chats you move into this space" };
  });
}

/** The space page for a space id or its tab token, or null when no such space exists any more. */
export function buildSpacePageModel(config: SidebarModelConfig, sources: SidebarSources, match: string, state: ScopePageState = {}): SpacePageModel | null {
  const { ctx, lens, nodes } = pageLens(config, sources, "space", state);
  const scoped = lens.groups.find((entry) => entry.scope.kind === "space" && matchesScope(entry.scope.id, match));
  if (!scoped) return null;
  const id = scoped.scope.id;
  const kind = spaceKind(id);
  const userSpace = kind === "user" ? sources.computers.flatMap((computer) => computer.spaces ?? []).find((space) => `user:${space.id}` === id) : undefined;
  const persisted = kind === "user" ? sources.ownerSpaces?.spaces.find((space) => `user:${space.id}` === id) : undefined;
  const group = persisted ? {
    ...scoped,
    items: [
      ...scopedSpaceNodes(sources, nodes, persisted.id, (item) => !isShelved(ctx, item)),
      ...scoped.items.filter((item) => item.kind === "chat"),
    ],
  } : scoped;
  const project = persisted ? persistedSpaceProject(persisted, sources)
    : kind === "project" ? linkedProject(sources, group.label) : userSpace?.repo ? linkedProject(sources, userSpace.repo) : null;
  const pinned = persisted?.pinned ?? sidebarPinnedScopes(config).some((pin) => pin.kind === "space" && sidebarSpaceId(pin.id) === id);
  const computers = kind === "herdr" || persisted?.placement.kind === "computer"
    ? sources.computers.find((entry) => entry.id === group.scope.computerId)?.label ?? "One computer" : "Any computer";
  const boundTo = project?.name ?? userSpace?.repo;
  return {
    id, kind, label: group.label, ...(group.color ? { color: group.color } : {}),
    facts: { items: group.items.length, computers: computersOf(group.items).size, ...(boundTo ? { boundTo } : {}) },
    ...groupRows(ctx, group),
    linkedProject: project,
    ...(group.herdrMapping ? { herdrMapping: group.herdrMapping } : {}),
    intake: persisted ? persistedSpaceIntake(persisted) : spaceIntake(kind, group, sources, project, userSpace?.repo),
    settings: { kind: SPACE_KIND_LABEL[kind], ...(group.color ? { color: group.color } : {}), computers, pinned },
  };
}

// ── Computer page (Figma 97.5) ──────────────────────────────────────────────────────────────────────────────────────

/** Health stats no host reports yet (97.5's CPU, memory, disk, uptime); typed so a source can fill them later. */
export interface ComputerHealthStats {
  cpu?: { percent: number; cores?: number };
  memory?: { usedBytes: number; totalBytes: number };
  disk?: { percent: number; totalBytes?: number };
  upSince?: string;
}

export interface ComputerPageProject { id: string; name: string; folder: string | null; branch?: string; terminals: number; checkouts: string[] }
export interface ComputerPageSpace { id: string; label: string; color?: SidebarSpaceColor; here: number; total: number }

export interface ComputerPageModel extends ScopePageRows {
  id: string;
  label: string;
  kind: StudioComputerIconKind;
  connection: MachineConnection;
  meta?: string;
  stale?: boolean;
  offline: boolean;
  /** An offline computer's last seen, as "3d"; absent when unknown. */
  lastSeen?: string;
  /** Facts the hosts already have. */
  facts: { terminals: number; agents: number; needsYou: number; working: number };
  /** Top item row key → the space it sits in (97.5 "space factory"). */
  spaceOf: Readonly<Record<string, { id: string; label: string }>>;
  projects: ComputerPageProject[];
  spaces: ComputerPageSpace[];
  /** No source reports these yet: null, never a guess. */
  stats: ComputerHealthStats | null;
  ports: number | null;
}

const isOffline = (connection: MachineConnection) => connection === "offline" || connection === "unavailable";

function forestKeys(node: ForestItem, into: string[]): string[] {
  into.push(node.key);
  for (const child of node.children) forestKeys(child, into);
  return into;
}

/** The computer page for a computer id or its tab token, or null when the computer was removed. */
export function buildComputerPageModel(config: SidebarModelConfig, sources: SidebarSources, match: string, state: ScopePageState = {}): ComputerPageModel | null {
  const computer = sources.computers.find((entry) => matchesScope(entry.id, match));
  if (!computer) return null;
  const { ctx, lens } = pageLens(config, sources, "computer", state);
  const group = lens.groups.find((entry) => entry.computer?.id === computer.id)!;
  const page = groupRows(ctx, group);
  const shelfCount = (shelf: string) => group.items.filter((item) => itemShelf(ctx, item) === shelf).length;

  // Spaces come from the Space lens over the same sources: which spaces hold items here, and each item's space.
  const spaces = pageLens(config, sources, "space", state).lens.groups;
  const spaceOf: Record<string, { id: string; label: string }> = {};
  const spaceRows: ComputerPageSpace[] = [];
  for (const space of spaces) {
    let here = 0;
    for (const item of space.items) {
      if (item.kind !== "node" || !computersOf([item]).has(computer.id)) continue;
      here += 1;
      for (const key of forestKeys(item.node, [])) spaceOf[key] ??= { id: space.scope.id, label: space.label };
    }
    if (here > 0) spaceRows.push({ id: space.scope.id, label: space.label, ...(space.color ? { color: space.color } : {}), here, total: space.items.length });
  }

  const projects = computer.projects.map((project): ComputerPageProject => {
    const terminals = computer.terminals.filter((terminal) => terminal.projectId === project.id);
    const checkouts = [...new Set(terminals.flatMap((terminal) => (terminal.checkout ? [terminal.checkout] : [])))];
    return { id: project.id, name: project.name, folder: project.folder ?? null, ...(project.branch ? { branch: project.branch } : {}), terminals: terminals.length, checkouts };
  });
  const lastSeen = isOffline(computer.connection) && computer.lastSeen ? relativeAge(computer.lastSeen, sources.now) : undefined;
  return {
    id: computer.id, label: computer.label, kind: computer.kind, connection: computer.connection,
    ...(computer.meta ? { meta: computer.meta } : {}), ...(computer.stale ? { stale: true } : {}),
    offline: isOffline(computer.connection), ...(lastSeen ? { lastSeen } : {}),
    facts: {
      terminals: computer.terminals.length,
      agents: (sources.agents ?? []).filter((agent) => agent.computerId === computer.id).length,
      needsYou: shelfCount("needs-you"),
      working: shelfCount("working"),
    },
    ...page,
    spaceOf,
    projects,
    spaces: spaceRows,
    stats: null,
    ports: null,
  };
}
