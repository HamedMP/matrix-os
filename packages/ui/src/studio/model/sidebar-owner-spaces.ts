import {
  MAX_STUDIO_SPACE_MEMBERS, StudioSpaceItemSchema, isHomeRelativeFolderPath, studioSpaceItemKey, studioSpaceMembershipProvenance,
  type StudioSpaceComputer, type StudioSpaceIntakeFacts, type StudioSpaceItem, type StudioSpaceMembership,
} from "@matrix-os/contracts/studio";
import { sidebarAgentKey } from "./sidebar-forest.js";
import { sidebarChatKey, sidebarTerminalKey, type SidebarOwnerSpaces, type SidebarSources } from "./sidebar-model.js";

export interface SidebarSpaceItemFact {
  rowKey: string;
  item: StudioSpaceItem;
  launch?: StudioSpaceIntakeFacts["launch"];
  herdr?: StudioSpaceIntakeFacts["herdr"];
}

export function sidebarStudioSpaceFacts(
  sources: SidebarSources,
  computers: Readonly<Record<string, StudioSpaceComputer>>,
): SidebarSpaceItemFact[] {
  const facts: SidebarSpaceItemFact[] = [];
  for (const computer of sources.computers) {
    const target = computers[computer.id];
    if (!target) continue;
    for (const terminal of computer.terminals) {
      if (facts.length >= MAX_STUDIO_SPACE_MEMBERS) return facts;
      const [workspaceId, tabId, extra] = terminal.id.split(":");
      const parsed = StudioSpaceItemSchema.safeParse(target.kind === "native"
        ? { kind: "native-terminal", computer: target, address: terminal.id, createdAtMs: terminal.createdAtMs }
        : { kind: "terminal", computer: target, workspaceId, tabId: extra === undefined ? tabId : undefined, incarnation: terminal.incarnation });
      if (!parsed.success) continue;
      const item = parsed.data;
      const rowKey = sidebarTerminalKey(computer.id, terminal.id);
      const path = target.kind === "runtime" && terminal.cwd != null && isHomeRelativeFolderPath(terminal.cwd) ? terminal.cwd : null;
      const fact: SidebarSpaceItemFact = { rowKey, item };
      if (path != null) fact.launch = { item, folder: { computer: target, path }, ...(terminal.launchRepoKey ? { repoKey: terminal.launchRepoKey } : {}) };
      if (terminal.herdrSession && terminal.herdrSpaceId) {
        fact.herdr = { item, source: { kind: "herdr", computer: target, session: terminal.herdrSession, spaceId: terminal.herdrSpaceId } };
      }
      facts.push(fact);
    }
  }

  for (const chat of sources.chats ?? []) {
    if (facts.length >= MAX_STUDIO_SPACE_MEMBERS) return facts;
    if (chat.ref?.kind === "shared") continue;
    const computerId = chat.computerId ?? (chat.ref?.kind === "chat" ? chat.ref.computerId : undefined);
    const computer = computerId ? computers[computerId] : undefined;
    const parsed = StudioSpaceItemSchema.safeParse({ kind: "chat", computer, chatId: chat.id });
    if (parsed.success) facts.push({ rowKey: sidebarChatKey(chat.id), item: parsed.data });
  }

  for (const agent of sources.agents ?? []) {
    if (facts.length >= MAX_STUDIO_SPACE_MEMBERS) return facts;
    const computer = computers[agent.computerId];
    if (computer?.kind === "runtime" && computer.runtimeSlot !== agent.runtimeSlot) continue;
    const parsed = StudioSpaceItemSchema.safeParse({ kind: "agent", computer, nodeId: agent.nodeId });
    if (parsed.success) facts.push({ rowKey: sidebarAgentKey(agent.computerId, agent.nodeId), item: parsed.data });
  }
  return facts;
}

export function withSidebarOwnerSpaces(
  sources: SidebarSources,
  ownerSpaces: SidebarOwnerSpaces,
  facts: readonly SidebarSpaceItemFact[],
  memberships: readonly StudioSpaceMembership[],
): SidebarSources {
  const manual = new Map(memberships.map((entry) => [`${entry.spaceId}|${studioSpaceItemKey(entry.item)}`, entry]));
  const knownSpaces = new Set(ownerSpaces.spaces.map(({ id }) => id));
  const spacesByRow = new Map<string, { assigned: string[]; excluded: string[] }>();
  for (const fact of facts) {
    const key = studioSpaceItemKey(fact.item);
    const assigned: string[] = [];
    const excluded: string[] = [];
    for (const space of ownerSpaces.spaces) {
      const membership = manual.get(`${space.id}|${key}`);
      if (membership?.present === false) excluded.push(space.id);
      else if (studioSpaceMembershipProvenance(space, fact.item, { manual: membership, launch: fact.launch, herdr: fact.herdr }).length > 0) assigned.push(space.id);
    }
    if (assigned.length || excluded.length) spacesByRow.set(fact.rowKey, { assigned, excluded });
  }
  const assign = <T extends { spaceIds?: readonly string[] | null; spaceExclusions?: readonly string[] }>(value: T, key: string, legacy = value.spaceIds) => {
    const membership = spacesByRow.get(key);
    const previouslyManaged = legacy?.some((id) => knownSpaces.has(id));
    if (!membership && !previouslyManaged && !value.spaceExclusions?.length) return value;
    return { ...value, spaceIds: [...(membership?.assigned ?? []), ...(legacy ?? []).filter((id) => !knownSpaces.has(id))],
      spaceExclusions: membership?.excluded };
  };
  return {
    ...sources, ownerSpaces,
    computers: sources.computers.map((computer) => ({ ...computer, terminals: computer.terminals.map((terminal) =>
      assign(terminal, sidebarTerminalKey(computer.id, terminal.id), terminal.spaceIds ?? (terminal.spaceId ? [terminal.spaceId] : undefined))) })),
    ...(sources.chats ? { chats: sources.chats.map((chat) => assign(chat, sidebarChatKey(chat.id))) } : {}),
    ...(sources.agents ? { agents: sources.agents.map((agent) => assign(agent, sidebarAgentKey(agent.computerId, agent.nodeId))) } : {}),
  };
}
