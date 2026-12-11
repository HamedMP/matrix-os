import type { SidebarCustomSectionFilter, SidebarUiConfigV2 } from "@matrix-os/contracts/studio";
import type { ComputerColor } from "../computers/computer-identity.js";
import type { SidebarRow, SidebarScope } from "./session-tree.js";
import { SIDEBAR_ROW_CAP } from "./session-tree.js";
import { sidebarPinnedScopes, type SidebarModelConfig, type SidebarPinnedScope } from "./sidebar-config.js";
import type { ForestItem } from "./sidebar-forest.js";
import { builder, filterItem, isHiddenFromSidebar, isStaleChat, itemComputers, pushList, type Ctx, type Item } from "./sidebar-items.js";
import { sidebarItems, sidebarSpaceId, type SidebarComputerSource, type SidebarModelState, type SidebarSources } from "./sidebar-model.js";
import { spaceColor } from "./sidebar-lens.js";
import { studioScopeToken } from "./scope-pages.js";
import { matchesSidebarV1CustomFilter, projectSidebarV1Config } from "./sidebar-v1-config.js";

export type StudioSidebarV1Scope =
  | { kind: "all"; id: "all" }
  | (SidebarScope & { kind: "computer" | "project" })
  | (SidebarScope & { kind: "space"; boundComputer?: SpaceComputerIdentity });

export const STUDIO_SIDEBAR_ALL: StudioSidebarV1Scope = { kind: "all", id: "all" };

export function studioSidebarV1ScopeKey(scope: StudioSidebarV1Scope): string {
  return JSON.stringify([scope.kind, scope.id, scope.kind === "project" ? scope.computerId ?? null : null]);
}

export function studioSidebarV1Pin(scope: StudioSidebarV1Scope): SidebarPinnedScope | null {
  if (scope.kind === "all") return null;
  const id = scope.kind === "project" && scope.computerId ? studioScopeToken(studioSidebarV1ScopeKey(scope)) : scope.id;
  return { kind: scope.kind, id };
}

type SpaceColor = ComputerColor | "blue" | "green" | "red" | "magenta";

export interface StudioSidebarV1ScopeRow {
  key: string;
  scope: StudioSidebarV1Scope;
  label: string;
  computer?: Pick<SidebarComputerSource, "kind" | "connection" | "meta">;
  color?: SpaceColor;
  path?: string;
  count?: number;
  pinned?: boolean;
  unavailable?: boolean;
  children?: StudioSidebarV1ScopeRow[];
}

export type StudioSidebarV1Section =
  | { id: "pinned" | "computers" | "projects"; rows: StudioSidebarV1ScopeRow[]; collapsed?: boolean }
  | { id: `custom:${string}`; title: string; rows: []; items: SidebarRow[]; collapsed?: boolean };

type SpaceComputerIdentity =
  | { kind: "runtime"; runtimeSlot: string }
  | { kind: "native"; deviceId: string; sshHost: string | null };

interface OwnerSpace {
  id: string;
  name: string;
  color?: SpaceColor | null;
  pinned: boolean;
  placement?: { kind: "all" } | { kind: "computer"; computer: SpaceComputerIdentity };
}

type StudioSidebarV1Sources = SidebarSources & {
  ownerSpaces?: { spaces: readonly OwnerSpace[]; computers?: Readonly<Record<string, SpaceComputerIdentity>> };
};

export interface StudioSidebarV1Model {
  sections: StudioSidebarV1Section[];
  rows: SidebarRow[];
  label: string;
  count: number;
  view?: Pick<ReturnType<typeof projectSidebarV1Config>, "lower" | "split" | "density" | "spaceMark">;
}

function occurrence(row: Omit<StudioSidebarV1ScopeRow, "key">, parent: string): StudioSidebarV1ScopeRow {
  return { ...row, key: JSON.stringify([parent, studioSidebarV1ScopeKey(row.scope)]) };
}

function nativeHerdrSpace(node: ForestItem) {
  const session = node.herdr?.session ?? node.anchor?.herdrSession;
  const spaceId = node.herdr?.spaceId ?? node.anchor?.herdrSpaceId;
  if (!session || !spaceId) return null;
  return {
    id: `herdr:${node.computerId}:${session}:${spaceId}`,
    label: node.herdr?.spaceName ?? node.anchor?.herdrSpace ?? spaceId,
  };
}

function visit(nodes: readonly Item[], run: (node: ForestItem) => void): void {
  const walk = (node: ForestItem) => {
    run(node);
    node.children.forEach(walk);
  };
  for (const item of nodes) if (item.kind === "node") walk(item.node);
}

function spaceMemberships(node: ForestItem): readonly string[] {
  const terminal = node.anchor?.spaceIds ?? (node.anchor?.spaceId ? [node.anchor.spaceId] : []);
  const agent = node.node && "spaceIds" in node.node && Array.isArray(node.node.spaceIds) ? node.node.spaceIds : [];
  return [...new Set<string>([...terminal, ...agent])];
}

function chatSpaceMemberships(chat: Extract<Item, { kind: "chat" }>["chat"]): readonly string[] {
  return "spaceIds" in chat && Array.isArray(chat.spaceIds) ? chat.spaceIds : [];
}

function chatComputerId(chat: Extract<Item, { kind: "chat" }>["chat"]): string | undefined {
  return chat.computerId ?? (chat.ref && "computerId" in chat.ref ? chat.ref.computerId : undefined);
}

function sameSpaceComputer(a: SpaceComputerIdentity | undefined, b: SpaceComputerIdentity): boolean {
  if (a?.kind === "runtime" && b.kind === "runtime") return a.runtimeSlot === b.runtimeSlot;
  return a?.kind === "native" && b.kind === "native" && a.deviceId === b.deviceId && a.sshHost === b.sshHost;
}

function includesNode(scope: StudioSidebarV1Scope, node: ForestItem): boolean {
  if (scope.kind === "all") return true;
  if (scope.kind === "computer") return node.computerId === scope.id;
  if (scope.kind === "project") {
    return (!scope.computerId || node.computerId === scope.computerId)
      && node.anchor?.projectId === scope.id;
  }
  if (!scope.id.startsWith("user:")) return nativeHerdrSpace(node)?.id === scope.id;
  return spaceMemberships(node).includes(scope.id.slice("user:".length));
}

function includesChat(scope: StudioSidebarV1Scope, chat: Extract<Item, { kind: "chat" }>["chat"]): boolean {
  const computerId = chatComputerId(chat);
  if (scope.kind === "all") return true;
  if (scope.kind === "computer") return computerId === scope.id;
  if (scope.kind === "space" && scope.id.startsWith("user:")) return chatSpaceMemberships(chat).includes(scope.id.slice("user:".length));
  return scope.kind === "project" && Boolean(computerId)
    && (!scope.computerId || computerId === scope.computerId) && chat.projectId === scope.id;
}

function scopedItems(ctx: Ctx, items: readonly Item[], scope: StudioSidebarV1Scope, computers: ReadonlyMap<string, SidebarComputerSource>, custom?: SidebarCustomSectionFilter): Item[] {
  const walk = (node: ForestItem): Item[] => {
    const computer = computers.get(node.computerId);
    // Keep a child with its own match reachable even if its parent is outside this scope.
    const children = node.children.flatMap(walk);
    if (!computer || !includesNode(scope, node)) return children;
    if (custom && !matchesSidebarV1CustomFilter(custom, {
      computerId: node.computerId, spaceIds: spaceMemberships(node), kind: node.kind === "agent" ? "agent" : "terminal",
      status: ctx.offline.has(node.computerId) ? "offline" : node.status, title: node.title,
    })) return children;
    const projected: ForestItem = { ...node, children: children.flatMap((item) => item.kind === "node" ? [item.node] : []) };
    const item: Item = { kind: "node", key: node.key, computer, node: projected, status: node.status, title: node.title, updatedAt: node.updatedAt };
    return isHiddenFromSidebar(ctx, item) ? children : [item];
  };
  return items.flatMap((item) => {
    if (item.kind === "node") return walk(item.node);
    if (!includesChat(scope, item.chat) || isStaleChat(ctx, item) || isHiddenFromSidebar(ctx, item)) return [];
    const computerId = chatComputerId(item.chat);
    if (custom && !matchesSidebarV1CustomFilter(custom, {
      computerId, kind: "chat", spaceIds: chatSpaceMemberships(item.chat), title: item.title,
      status: computerId && ctx.offline.has(computerId) ? "offline" : item.status,
    })) return [];
    return [item];
  });
}

function scopeCounts(items: readonly Item[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  const add = (scope: StudioSidebarV1Scope) => {
    const key = studioSidebarV1ScopeKey(scope);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  const makeScopes = (computerId?: string, projectId?: string | null) => {
    add(STUDIO_SIDEBAR_ALL);
    if (!computerId) return;
    add({ kind: "computer", id: computerId });
    if (projectId) add({ kind: "project", id: projectId, computerId });
  };
  visit(items, (node) => {
    if (node.kind === "split") return;
    makeScopes(node.computerId, node.anchor?.projectId);
    for (const id of spaceMemberships(node)) add({ kind: "space", id: `user:${id}` });
    const native = nativeHerdrSpace(node);
    if (native) add({ kind: "space", id: native.id });
  });
  for (const item of items) {
    if (item.kind !== "chat") continue;
    const chat = item.chat;
    makeScopes(chatComputerId(chat), chat.projectId);
    for (const id of chatSpaceMemberships(chat)) add({ kind: "space", id: `user:${id}` });
  }
  return counts;
}

export function buildStudioSidebarV1(
  config: SidebarModelConfig,
  sources: StudioSidebarV1Sources,
  selection: StudioSidebarV1Scope,
  state: SidebarModelState & { viewConfig?: SidebarUiConfigV2 } = {},
): StudioSidebarV1Model {
  const { ctx, nodes, chats } = sidebarItems({ ...config, groupBy: "space", thenBy: "none" }, sources, state);
  const computers = new Map(sources.computers.map((computer) => [computer.id, computer]));
  const herdrSpaces = new Map<string, Map<string, string>>();
  const memberSpaces = new Map<string, Set<string>>();
  const addMemberships = (computerId: string, ids: readonly string[]) => {
    if (!ids.length) return;
    let known = memberSpaces.get(computerId);
    if (!known) { known = new Set(); memberSpaces.set(computerId, known); }
    ids.forEach((id) => known.add(id));
  };
  visit(nodes, (node) => {
    addMemberships(node.computerId, spaceMemberships(node));
    const space = nativeHerdrSpace(node);
    if (!space) return;
    let labels = herdrSpaces.get(node.computerId);
    if (!labels) { labels = new Map(); herdrSpaces.set(node.computerId, labels); }
    labels.set(space.id, space.label);
  });
  for (const item of chats) {
    if (item.kind !== "chat") continue;
    const id = chatComputerId(item.chat);
    if (id) addMemberships(id, chatSpaceMemberships(item.chat));
  }
  const ownerRecords = sources.ownerSpaces?.spaces ?? [];
  const representedOwners = new Set<string>();
  const all = occurrence({ scope: STUDIO_SIDEBAR_ALL, label: "All" }, "computers");
  const projectRows: StudioSidebarV1ScopeRow[] = [];
  const computerRows = sources.computers.map((computer) => {
    const row = occurrence({ scope: { kind: "computer", id: computer.id }, label: computer.label, computer }, "computers");
    const projects = computer.projects.map((project) => ({
      scope: { kind: "project", id: project.id, computerId: computer.id } as const,
      label: project.name, path: project.folder ?? undefined,
    }));
    projectRows.push(...projects.map((project) => occurrence(project, "projects")));
    const knownUserSpaces = new Map<string, Pick<OwnerSpace, "id" | "name" | "color" | "placement">>(
      (computer.spaces ?? []).map((space) => [space.id, space]),
    );
    const memberships = memberSpaces.get(computer.id);
    const identity = sources.ownerSpaces?.computers?.[computer.id];
    for (const space of ownerRecords) {
      const bound = space.placement?.kind === "computer" && sameSpaceComputer(identity, space.placement.computer);
      if (bound || memberships?.has(space.id) || knownUserSpaces.has(space.id)) {
        knownUserSpaces.set(space.id, space);
        representedOwners.add(space.id);
      }
    }
    const userSpaces = [...knownUserSpaces.values()].map((space) => occurrence({
      scope: { kind: "space", id: `user:${space.id}`, computerId: computer.id,
        ...(space.placement?.kind === "computer" ? { boundComputer: space.placement.computer } : {}) },
      label: space.name, color: space.color ?? spaceColor(`user:${space.id}`),
    }, row.key));
    const nativeSpaces = [...(herdrSpaces.get(computer.id) ?? [])].map(([id, label]) => occurrence({
      scope: { kind: "space", id, computerId: computer.id }, label, color: spaceColor(id),
    }, row.key));
    row.children = [...userSpaces, ...nativeSpaces, ...projects.map((project) => occurrence(project, row.key))];
    return row;
  });

  const ownerSpaces = ownerRecords.map((space) => {
    const boundComputer = space.placement?.kind === "computer" ? space.placement.computer : undefined;
    const unavailable = boundComputer && !sources.computers.some(({ id }) => sameSpaceComputer(sources.ownerSpaces?.computers?.[id], boundComputer));
    return {
      row: occurrence({
        scope: { kind: "space", id: `user:${space.id}`, ...(boundComputer ? { boundComputer } : {}) },
        label: space.name, color: space.color ?? spaceColor(`user:${space.id}`),
        ...(unavailable ? { unavailable: true } : {}),
      }, "pinned"),
      pinned: space.pinned,
      empty: !representedOwners.has(space.id),
    };
  });
  const ownerIds = new Set(ownerSpaces.map(({ row }) => row.scope.id));
  const ownerRows = ownerSpaces.map(({ row }) => row);
  const unplaced = ownerSpaces.filter(({ empty }) => empty).map(({ row }) => occurrence(row, "computers"));
  const scopes = [all, ...unplaced, ...computerRows, ...computerRows.flatMap((row) => row.children ?? [])];
  const pinnedRows = ownerSpaces.filter(({ pinned }) => pinned).map(({ row }) => row);
  const pinnedKeys = new Set(pinnedRows.map(({ scope }) => studioSidebarV1ScopeKey(scope)));
  for (const pin of sidebarPinnedScopes(config)) {
    if (pin.kind === "space" && ownerIds.has(sidebarSpaceId(pin.id))) continue;
    const matching = scopes.filter(({ scope }) => scope.kind === pin.kind
      && (studioSidebarV1Pin(scope)?.id === pin.id || (pin.kind === "space" && scope.id === sidebarSpaceId(pin.id))
        || (pin.kind === "project" && scope.id === pin.id)));
    const [row] = matching;
    if (!row || (pin.kind === "project" && matching.length !== 1)) continue;
    const key = studioSidebarV1ScopeKey(row.scope);
    if (pinnedKeys.has(key)) continue;
    pinnedKeys.add(key);
    const scope = row.scope.kind === "space" && row.scope.id.startsWith("user:") ? { kind: "space" as const, id: row.scope.id } : row.scope;
    pinnedRows.push(occurrence({ scope, label: row.label, color: row.color, computer: row.computer }, "pinned"));
  }
  const counts = scopeCounts(scopedItems(ctx, [...nodes, ...chats], STUDIO_SIDEBAR_ALL, computers));
  for (const row of [...scopes, ...pinnedRows, ...projectRows]) {
    const key = studioSidebarV1ScopeKey(row.scope);
    row.pinned = pinnedKeys.has(key);
    row.count = counts.get(key) ?? 0;
  }
  const selectedKey = studioSidebarV1ScopeKey(selection);
  const label = selection.kind === "all" ? "Everything" : [...ownerRows, ...scopes].find(({ scope }) => studioSidebarV1ScopeKey(scope) === selectedKey)?.label ?? selection.id;
  const items = scopedItems(ctx, [...nodes, ...chats], selection, computers).flatMap((item) => filterItem(ctx, item) ?? []);
  const b = builder(state.cap ?? SIDEBAR_ROW_CAP);
  const displayedComputers = new Set<string>();
  items.forEach((item) => itemComputers(item, displayedComputers));
  pushList(ctx, b, items, 0, selectedKey, { chips: displayedComputers.size > 1 });
  let count = items.filter((item) => item.kind === "chat").length;
  visit(items, (node) => { if (node.kind !== "split") count += 1; });

  const builtins: Record<"pinned" | "computers" | "projects", StudioSidebarV1Section> = {
    pinned: { id: "pinned", rows: pinnedRows, collapsed: config.sections.find(({ kind }) => kind === "pinned")?.collapsed },
    computers: { id: "computers", rows: [all, ...unplaced, ...computerRows] },
    projects: { id: "projects", rows: projectRows },
  };
  if (!state.viewConfig) return { sections: Object.values(builtins), rows: b.rows, label, count };

  const { upper, ...view } = projectSidebarV1Config(state.viewConfig);
  const sections = upper.map((section): StudioSidebarV1Section => {
    if (section.kind !== "custom") return { ...builtins[section.kind], collapsed: section.collapsed };
    const custom = scopedItems(ctx, [...nodes, ...chats], STUDIO_SIDEBAR_ALL, computers, section.filter)
      .flatMap((item) => filterItem(ctx, item) ?? []);
    const list = builder(state.cap ?? SIDEBAR_ROW_CAP);
    pushList(ctx, list, custom, 0, section.id, { chips: true });
    return { id: `custom:${section.id}`, title: section.title, collapsed: section.collapsed, rows: [], items: list.rows };
  });
  return { sections, rows: b.rows, label, count, view };
}
