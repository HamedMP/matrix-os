import { identifyAgent } from "@matrix-os/contracts/terminal-agent-status";
import type { ComputerColor } from "../computers/computer-identity.js";
import type { StudioStatusKind } from "../icon-map.js";
import type { SidebarRow, SidebarScope } from "./session-tree.js";
import { SIDEBAR_ROW_CAP } from "./session-tree.js";
import { sidebarPinnedScopes, type SidebarModelConfig, type SidebarPinnedScope } from "./sidebar-config.js";
import type { ForestItem, ForestTerminal } from "./sidebar-forest.js";
import { builder, filterItem, isHiddenFromSidebar, isStaleChat, itemComputers, pushItem, pushList, rankItems, type Ctx, type Item } from "./sidebar-items.js";
import { terminalDisplayLabel, terminalDisplayName } from "./terminal-display-name.js";
import { sidebarItems, sidebarSpaceId, type SidebarComputerSource, type SidebarModelState, type SidebarSources } from "./sidebar-model.js";
import { spaceColor } from "./sidebar-lens.js";
import { studioScopeToken } from "./scope-pages.js";
import { mostUrgentTabStatus, sidebarV1Tabs, sidebarV1TerminalSpace, type StudioSidebarV1Tab } from "./sidebar-v1-tabs.js";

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
  running?: number;
  pinned?: boolean;
  unavailable?: boolean;
  children?: StudioSidebarV1ScopeRow[];
  tabs?: StudioSidebarV1Tab[];
  status?: StudioStatusKind;
}

export interface StudioSidebarV1Section {
  id: "pinned" | "computers" | "projects";
  rows: StudioSidebarV1ScopeRow[];
  collapsed?: boolean;
}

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

interface UnsortedSpace {
  scope: Extract<StudioSidebarV1Scope, { kind: "space" }>;
  tabIds: ReadonlySet<string>;
  knownUserSpaces: ReadonlyMap<string, unknown>;
}

type StudioSidebarV1Sources = SidebarSources & {
  ownerSpaces?: { spaces: readonly OwnerSpace[]; computers?: Readonly<Record<string, SpaceComputerIdentity>> };
};

export interface StudioSidebarV1Model {
  sections: StudioSidebarV1Section[];
  /** Canonical owner rows include cross-computer and empty Spaces once. */
  spaces?: StudioSidebarV1ScopeRow[];
  rows: SidebarRow[];
  /** Scoped terminal navigation still includes shells even though the lower pane displays agents. */
  terminalRows: SidebarRow[];
  /** Library browse mode also exposes plain shells, once per session. */
  /** Inventory includes sessions behind folded groups and the recent chat cutoff. */
  inventory?: (scope?: StudioSidebarV1Scope) => SidebarRow[];
  browseSessions?: () => { rows: SidebarRow[]; count: number };
  label: string;
  count: number;
}

function occurrence(row: Omit<StudioSidebarV1ScopeRow, "key">, parent: string): StudioSidebarV1ScopeRow {
  return { ...row, key: JSON.stringify([parent, studioSidebarV1ScopeKey(row.scope)]) };
}

function nativeHerdrSpace(node: ForestItem) {
  if (node.anchor) return sidebarV1TerminalSpace(node.computerId, node.anchor);
  const session = node.herdr?.session;
  const spaceId = node.herdr?.spaceId;
  if (!session || !spaceId) return null;
  return {
    id: `herdr:${node.computerId}:${session}:${spaceId}`,
    label: node.herdr?.spaceName ?? spaceId,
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

export function sameSpaceComputer(a: SpaceComputerIdentity | undefined, b: SpaceComputerIdentity): boolean {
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

function nodeInUnsorted(space: UnsortedSpace, node: ForestItem): boolean {
  const id = node.terminal?.id ?? node.anchor?.id;
  return node.computerId === space.scope.computerId && !!id && space.tabIds.has(id)
    && !spaceMemberships(node).some((spaceId) => space.knownUserSpaces.has(spaceId));
}

function chatInUnsorted(space: UnsortedSpace, chat: Extract<Item, { kind: "chat" }>["chat"]): boolean {
  return chatComputerId(chat) === space.scope.computerId && !chatSpaceMemberships(chat).some((spaceId) => space.knownUserSpaces.has(spaceId));
}

function eligibleChat(ctx: Ctx, item: Extract<Item, { kind: "chat" }>): boolean {
  return !isStaleChat(ctx, item) && !isHiddenFromSidebar(ctx, item);
}

function agentTitle(terminal: ForestTerminal) {
  const shortId = terminal.id.split(/[:/]/).at(-1);
  const named = (value?: string | null) => {
    const label = terminalDisplayLabel(value);
    return label && !/^\d+$/.test(label) && label !== terminal.id && label !== shortId ? label : undefined;
  };
  const typed = terminal.workspaceTab?.tabName;
  const topic = named(terminal.agentSessionTitle);
  const title = named(terminal.workspaceTab ? typed : terminal.herdrTab) ?? topic
    ?? named(terminalDisplayName({ cwd: terminal.currentFolder ?? terminal.cwd, paneId: "" }))
    ?? named(terminal.agentFolderLabel) ?? named(terminal.title) ?? "Agent session";
  return { title, topic };
}

function agentPaneChat(item: Extract<Item, { kind: "chat" }>): Item {
  const { chat } = item;
  const original = chat.title.trim();
  if (original && !/^(?:\d+|(?:fork · )?(?:hi|hello|hey)[.!]*)$/i.test(original)) return item;
  const folder = chat.git?.checkout?.root;
  const basename = folder ? terminalDisplayName({ cwd: folder, paneId: "" }) : "";
  const title = basename && !/^\d+$/.test(basename) ? basename : !original || /^\d+$/.test(original) ? "Chat" : original;
  return title === chat.title ? item : { ...item, title, chat: { ...chat, title } };
}

function scopedItems(ctx: Ctx, items: readonly Item[], scope: StudioSidebarV1Scope, computers: ReadonlyMap<string, SidebarComputerSource>,
  { agentsOnly = false, includeShells = false, unsorted }: { agentsOnly?: boolean; includeShells?: boolean; unsorted?: UnsortedSpace } = {},
): Item[] {
  const walk = (node: ForestItem): Item[] => {
    const computer = computers.get(node.computerId);
    // Keep a child with its own match reachable even if its parent is outside this scope.
    const children = node.children.flatMap(walk);
    if (!computer || !(unsorted ? nodeInUnsorted(unsorted, node) : includesNode(scope, node))) return children;
    const agent = identifyAgent(node.terminal?.foregroundAgent);
    if (agentsOnly && !includeShells && (node.kind === "split" || !agent)) return children;
    const projected: ForestItem = { ...node, children: children.flatMap((item) => item.kind === "node" ? [item.node] : []),
    };
    if (agentsOnly && agent && node.terminal) {
      const { title, topic } = agentTitle(node.terminal);
      projected.title = title;
      projected.terminal = { ...node.terminal, title, agentSessionTitle: topic, agent };
      projected.children = rankItems(ctx, children).flatMap(({ item }) => item.kind === "node" ? [item.node] : []);
    }
    const item: Item = { kind: "node", key: node.key, computer, node: projected, status: node.status, title: projected.title, updatedAt: node.updatedAt };
    return isHiddenFromSidebar(ctx, item) ? children : [item];
  };
  return items.flatMap((item) => {
    if (item.kind === "node") return walk(item.node);
    const matches = unsorted ? chatInUnsorted(unsorted, item.chat) : includesChat(scope, item.chat);
    return matches && eligibleChat(ctx, item) ? [agentsOnly ? agentPaneChat(item) : item] : [];
  });
}

function scopeCounts(items: readonly Item[], unsortedByComputer: ReadonlyMap<string, UnsortedSpace>) {
  const counts = new Map<string, number>();
  const running = new Map<string, number>();
  const add = (scope: StudioSidebarV1Scope) => {
    const key = studioSidebarV1ScopeKey(scope);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  const makeScopes = (status: StudioStatusKind, computerId?: string, projectId?: string | null) => {
    if (status === "working") {
      for (const scope of [STUDIO_SIDEBAR_ALL, ...(computerId ? [{kind:"computer" as const,id:computerId}] : [])]) {
        const key = studioSidebarV1ScopeKey(scope);
        running.set(key, (running.get(key) ?? 0) + 1);
      }
    }
    add(STUDIO_SIDEBAR_ALL);
    if (!computerId) return;
    add({ kind: "computer", id: computerId });
    if (projectId) add({ kind: "project", id: projectId, computerId });
  };
  visit(items, (node) => {
    if (node.kind === "split") return;
    makeScopes(node.status, node.computerId, node.anchor?.projectId);
    for (const id of spaceMemberships(node)) add({ kind: "space", id: `user:${id}` });
    const native = nativeHerdrSpace(node);
    if (native) add({ kind: "space", id: native.id });
    const unsorted = unsortedByComputer.get(node.computerId);
    if (unsorted && nodeInUnsorted(unsorted, node)) add(unsorted.scope);
  });
  for (const item of items) {
    if (item.kind !== "chat") continue;
    const chat = item.chat;
    const computerId = chatComputerId(chat);
    makeScopes(item.status, computerId, chat.projectId);
    for (const id of chatSpaceMemberships(chat)) add({ kind: "space", id: `user:${id}` });
    const unsorted = computerId && unsortedByComputer.get(computerId);
    if (unsorted && chatInUnsorted(unsorted, chat)) add(unsorted.scope);
  }
  return { counts, running };
}

export function buildStudioSidebarV1(
  config: SidebarModelConfig,
  sources: StudioSidebarV1Sources,
  selection: StudioSidebarV1Scope,
  state: SidebarModelState = {},
): StudioSidebarV1Model {
  const { ctx, nodes, chats } = sidebarItems({ ...config, groupBy: "space", thenBy: "none" }, sources, state);
  const computers = new Map(sources.computers.map((computer) => [computer.id, computer]));
  const discoveredSpaces = new Map<string, Map<string, string>>();
  const memberSpaces = new Map<string, Set<string>>();
  const liveChatsByComputer = new Map<string, Extract<Item, { kind: "chat" }>["chat"][]>();
  const chatStatus = new Map<string, StudioStatusKind>();
  const chatStatusKey = (id: string, computerId?: string) => JSON.stringify([id, computerId ?? null]);
  const addMemberships = (computerId: string, ids: readonly string[]) => {
    if (!ids.length) return;
    let known = memberSpaces.get(computerId);
    if (!known) { known = new Set(); memberSpaces.set(computerId, known); }
    ids.forEach((id) => known.add(id));
  };
  visit(nodes, (node) => {
    addMemberships(node.computerId, spaceMemberships(node));
    if (!node.herdr) return;
    const space = nativeHerdrSpace(node);
    if (!space) return;
    const labels = discoveredSpaces.get(node.computerId) ?? new Map<string, string>();
    labels.set(space.id, space.label);
    discoveredSpaces.set(node.computerId, labels);
  });
  for (const item of chats) {
    if (item.kind !== "chat") continue;
    const id = chatComputerId(item.chat);
    const memberships = chatSpaceMemberships(item.chat);
    if (id) addMemberships(id, memberships);
    if (!eligibleChat(ctx, item)) continue;
    if (id) {
      const live = liveChatsByComputer.get(id) ?? [];
      live.push(item.chat);
      liveChatsByComputer.set(id, live);
    }
    for (const spaceId of memberships) {
      const key = chatStatusKey(spaceId, id);
      chatStatus.set(key, mostUrgentTabStatus([chatStatus.get(key), item.status]) ?? item.status);
    }
  }
  const ownerRecords = sources.ownerSpaces?.spaces ?? [];
  const representedOwners = new Set<string>();
  const all = occurrence({ scope: STUDIO_SIDEBAR_ALL, label: "All" }, "computers");
  const projectRows: StudioSidebarV1ScopeRow[] = [];
  const unsortedByComputer = new Map<string, UnsortedSpace>();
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
    const tabGroups = sidebarV1Tabs(computer, knownUserSpaces);
    const tabProps = (group?: ReadonlyMap<string, StudioSidebarV1Tab>, chat?: StudioStatusKind) => {
      const tabs = [...(group?.values() ?? [])];
      return { tabs, status: mostUrgentTabStatus([chat, ...tabs.map(({ status }) => status)]) };
    };
    const userSpaces = [...knownUserSpaces.values()].map((space) => occurrence({
      scope: { kind: "space", id: `user:${space.id}`, computerId: computer.id,
        ...(space.placement?.kind === "computer" ? { boundComputer: space.placement.computer } : {}) },
      label: space.name, color: space.color ?? spaceColor(`user:${space.id}`),
      ...tabProps(tabGroups.members.get(space.id), chatStatus.get(chatStatusKey(space.id, computer.id))),
    }, row.key));
    const nativeNames = new Map(discoveredSpaces.get(computer.id));
    for (const [id, group] of tabGroups.native) nativeNames.set(id, group.label);
    const nativeSpaces = [...nativeNames].map(([id, label]) => occurrence({
      scope: { kind: "space", id, computerId: computer.id }, label, color: spaceColor(id), ...tabProps(tabGroups.native.get(id)?.tabs),
    }, row.key));
    row.children = [...userSpaces, ...nativeSpaces];
    const unsortedScope = { kind: "space", id: `unsorted:${computer.id}`, computerId: computer.id } as const;
    const unsorted: UnsortedSpace = {
      scope: unsortedScope, knownUserSpaces,
      tabIds: new Set([...tabGroups.loose.values()].flatMap((tab) => tab.rows.map((pane) => pane.session.id))),
    };
    const chatUrgency = mostUrgentTabStatus(liveChatsByComputer.get(computer.id)?.flatMap((chat) =>
      chatInUnsorted(unsorted, chat) ? [chat.status] : [],
    ) ?? []);
    if (tabGroups.loose.size || chatUrgency || (selection.kind === "space" && selection.id === unsortedScope.id)) {
      const { tabs, status } = tabProps(tabGroups.loose, chatUrgency);
      unsortedByComputer.set(computer.id, unsorted);
      row.children.push(occurrence({ scope: unsortedScope, label: "Unsorted", tabs, status }, row.key));
    }
    return row;
  });

  const representedStatus = new Map<string, StudioStatusKind>();
  for (const row of computerRows) for (const child of row.children ?? []) {
    if (child.scope.kind !== "space" || !child.status) continue;
    const { id } = child.scope;
    representedStatus.set(id, mostUrgentTabStatus([representedStatus.get(id), child.status]) ?? child.status);
  }
  const ownerSpaces = ownerRecords.map((space) => {
    const boundComputer = space.placement?.kind === "computer" ? space.placement.computer : undefined;
    const unavailable = boundComputer && !sources.computers.some(({ id }) => sameSpaceComputer(sources.ownerSpaces?.computers?.[id], boundComputer));
    const id = `user:${space.id}`;
    return {
      row: occurrence({
        scope: { kind: "space", id, ...(boundComputer ? { boundComputer } : {}) },
        label: space.name, color: space.color ?? spaceColor(id),
        status: mostUrgentTabStatus([representedStatus.get(id), chatStatus.get(chatStatusKey(space.id))]),
        ...(unavailable ? { unavailable: true } : {}),
      }, "pinned"),
      pinned: space.pinned,
      empty: !representedOwners.has(space.id),
    };
  });
  const ownerIds = new Set(ownerSpaces.map(({ row }) => row.scope.id));
  const ownerRows = ownerSpaces.map(({ row }) => row);
  const unplaced = ownerSpaces.filter(({ empty }) => empty).map(({ row }) => occurrence(row, "computers"));
  const scopes = [all, ...unplaced, ...computerRows, ...computerRows.flatMap((row) => row.children ?? []), ...projectRows];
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
  const {counts, running} = scopeCounts(scopedItems(ctx, [...nodes, ...chats], STUDIO_SIDEBAR_ALL, computers), unsortedByComputer);
  for (const row of [...scopes, ...pinnedRows, ...ownerRows]) {
    const key = studioSidebarV1ScopeKey(row.scope);
    row.pinned = pinnedKeys.has(key);
    row.count = counts.get(key) ?? 0;
    if (row.scope.kind === "computer" || row.scope.kind === "all") row.running = running.get(key) ?? 0;
  }
  const selectedKey = studioSidebarV1ScopeKey(selection);
  const label = selection.kind === "all" ? "Everything" : [...ownerRows, ...scopes].find(({ scope }) => studioSidebarV1ScopeKey(scope) === selectedKey)?.label ?? selection.id;
  const candidateUnsorted = selection.kind === "space" && selection.computerId ? unsortedByComputer.get(selection.computerId) : undefined;
  const unsorted = candidateUnsorted?.scope.id === selection.id ? candidateUnsorted : undefined;
  const inventory = (scope: StudioSidebarV1Scope = STUDIO_SIDEBAR_ALL) => {
    const b = builder(state.cap ?? SIDEBAR_ROW_CAP);
    const full = { ...ctx, collapsed: {}, filter: "" };
    const candidate = scope.kind === "space" && scope.computerId ? unsortedByComputer.get(scope.computerId) : undefined;
    const scoped = scopedItems(full, nodes, scope, computers, {
      agentsOnly: true, includeShells: true, unsorted: candidate?.scope.id === scope.id ? candidate : undefined,
    });
    for (const item of scoped) if (!pushItem(full,b,item,0,{ chips:true })) break;
    for (const item of chats) {
      if (item.kind !== "chat" || !includesChat(scope,item.chat) || isHiddenFromSidebar(full,item)) continue;
      if(!b.push({type:"chat",depth:0,key:item.key,chat:item.chat,pinned:false})) break;
    }
    return b.rows;
  };
  const projectSessions = (includeShells: boolean) => {
    const items = scopedItems(ctx, [...nodes, ...chats], selection, computers, { agentsOnly: true, includeShells, unsorted }).flatMap((item) => filterItem(ctx, item) ?? []);
    const b = builder(state.cap ?? SIDEBAR_ROW_CAP);
    const displayedComputers = new Set<string>();
    items.forEach((item) => itemComputers(item, displayedComputers));
    pushList(ctx, b, items, 0, selectedKey, { chips: displayedComputers.size > 1 });
    let count = items.filter((item) => item.kind === "chat").length;
    visit(items, (node) => { if (node.kind !== "split") count += 1; });
    return { rows: b.rows, count };
  };
  const terminals = builder(state.cap ?? SIDEBAR_ROW_CAP);
  const terminalItems = scopedItems(ctx, nodes, selection, computers, { unsorted }).flatMap((item) => filterItem(ctx, item) ?? []);
  pushList(ctx, terminals, terminalItems, 0, selectedKey, { chips: false });
  return {
    spaces: ownerRows,
    sections: [
      { id: "pinned", rows: pinnedRows, collapsed: config.sections.find(({ kind }) => kind === "pinned")?.collapsed },
      { id: "computers", rows: [all, ...unplaced, ...computerRows] },
      { id: "projects", rows: projectRows },
    ],
    inventory, ...projectSessions(false), terminalRows: terminals.rows, label,
    browseSessions: () => projectSessions(true),
  };
}
