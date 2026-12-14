import { findLiveSpace, liveSpaces, type ComputersState, type TerminalsPort, type WorldSnapshot } from "@mos/client";
import type {
  Computer,
  ComputerId,
  Project,
  ProjectId,
  Session,
  SessionId,
  SpaceId,
  TerminalFacts,
} from "@mos/contracts";
import { HarnessIcon, harnessNames, isHarness, type Harness } from "@mos/ui/components/harness-icon";
import type { Status } from "@mos/ui/components/status";
import type { useRouter } from "@tanstack/react-router";
import { MessageSquare, Terminal } from "lucide-react";
import { useCallback, useMemo, useSyncExternalStore, type ReactNode } from "react";

import { useChatTabs } from "../chat/tabs";
import { liveWorkspaceKey, openLiveTerminal } from "../computers/open-live";
import { computersPort, useComputers } from "../computers/use-computers";
import { workspaceKeyOf } from "../terminal/actions";
import { factsFor, home, paneAgent, paneCwd, paneName } from "../terminal/facts";
import { SessionMark } from "../terminal/marks";
import { openSessionTab, type SessionTab } from "../terminal/session-tabs";
import { useAllWorkspaces, type Workspace } from "../terminal/store";
import { panesOf } from "../terminal/tree";
import { useTerminals, useWorld } from "../world";
import { resolveScope, useScope, type Scope } from "./scope";

type Router = ReturnType<typeof useRouter>;
type Port = readonly [ComputerId, TerminalsPort];
type FactsMap = ReadonlyMap<string, readonly TerminalFacts[]>;

let cache: { readonly parts: readonly (readonly TerminalFacts[])[]; readonly value: FactsMap } | undefined;

const snapshotOf = (ports: readonly Port[]): FactsMap => {
  const parts = ports.map(([, port]) => port.facts());
  if (cache && cache.parts.length === parts.length && cache.parts.every((part, index) => part === parts[index]))
    return cache.value;
  const value = new Map(ports.map(([id], index) => [id, parts[index] ?? []]));
  cache = { parts, value };
  return value;
};

const noFacts: readonly TerminalFacts[] = [];

/** Where a workspace's terminals run: `computer:<id>` or a live Space from another computer. */
const workspaceComputer = (key: string, remote: ComputersState) => {
  if (key.startsWith("computer:"))
    return { computerId: key.slice("computer:".length), spaceId: undefined as SpaceId | undefined };
  if (!key.startsWith("space:")) return undefined;
  const spaceId = key.slice("space:".length);
  const ref = findLiveSpace(remote, spaceId);
  return ref ? { computerId: ref.computer.id, spaceId: ref.id } : undefined;
};

/** Terminal facts for every computer that has open terminals, keyed by computer id. */
export const useFactsByComputer = () => {
  const world = useWorld();
  const local = useTerminals();
  const remote = useComputers();
  const workspaces = useAllWorkspaces();
  const ports = useMemo(() => {
    const busy = new Set(
      Object.entries(workspaces)
        .filter(([, workspace]) => workspace.tabs.length > 0)
        .flatMap(([key]) => workspaceComputer(key, remote)?.computerId ?? []),
    );
    return world.computers.flatMap((computer): Port[] => {
      if (computer.isThisComputer) return [[computer.id, local]];
      if (computer.reachability !== "online" || !busy.has(computer.id)) return [];
      const port = computersPort().terminals(computer.id);
      return port ? [[computer.id, port]] : [];
    });
  }, [world.computers, local, remote, workspaces]);
  const subscribe = useCallback(
    (onChange: () => void) => {
      const stops = ports.map(([, port]) => port.subscribe(onChange));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [ports],
  );
  const map = useSyncExternalStore(subscribe, () => snapshotOf(ports));
  return useCallback((computerId: string) => map.get(computerId) ?? noFacts, [map]);
};

const trimSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

/** The project whose checkout on this computer holds the folder, deepest checkout first. */
export const projectAt = (world: WorldSnapshot, computerId: string, cwd: string | undefined): Project | undefined => {
  if (!cwd) return undefined;
  const here = trimSlash(home(cwd));
  let best: { project: Project; length: number } | undefined;
  for (const project of world.projects) {
    for (const location of project.locations) {
      if (location.computerId !== computerId) continue;
      const root = trimSlash(home(location.path));
      const inside = here === root || here.startsWith(`${root}/`);
      if (inside && (!best || root.length > best.length)) best = { project, length: root.length };
    }
  }
  return best?.project;
};

/** One session the user can see: an open tab (terminal or chat) or a session running on a computer. */
export type LiveItem = {
  readonly id: string;
  readonly kind: "terminal" | "agent" | "chat";
  readonly title: string;
  readonly computerId: ComputerId;
  readonly projectId: ProjectId | null;
  readonly status: Status;
  readonly harness: Harness | undefined;
  readonly branch: string | null;
  readonly mark: ReactNode;
  readonly sessionIds: readonly SessionId[];
  readonly spaceIds: readonly string[];
  /** Set when the item is an open tab in the sidebar. */
  readonly tab: SessionTab | undefined;
  readonly session: Session | undefined;
};

export const kindLabel = (item: LiveItem) =>
  item.kind === "chat" ? "Chat" : item.kind === "agent" && item.harness ? harnessNames[item.harness] : "Terminal";

/** This computer first, then the rest in library order. */
export const orderedComputers = (computers: readonly Computer[]) => [
  ...computers.filter((computer) => computer.isThisComputer),
  ...computers.filter((computer) => !computer.isThisComputer),
];

const terminalItems = (
  world: WorldSnapshot,
  key: string,
  workspace: Workspace,
  at: { readonly computerId: ComputerId; readonly spaceId: SpaceId | undefined },
  facts: readonly TerminalFacts[],
) =>
  workspace.tabs.map((tab): LiveItem => {
    const pane = workspace.panes[tab.focused];
    const paneFacts = pane ? factsFor(facts, pane.sessionId) : undefined;
    const agent = paneAgent(paneFacts);
    const project = projectAt(world, at.computerId, paneCwd(pane, paneFacts));
    const sessionIds = panesOf(tab.tree).flatMap((paneId) => workspace.panes[paneId]?.sessionId ?? []);
    return {
      id: `terminal:${key}:${tab.id}`,
      kind: agent ? "agent" : "terminal",
      title: paneName(pane, paneFacts),
      computerId: at.computerId,
      projectId: project?.id ?? null,
      status: agent?.status ?? "idle",
      harness: agent?.harness,
      branch: null,
      mark: <SessionMark facts={paneFacts} />,
      sessionIds,
      spaceIds: at.spaceId ? [at.spaceId] : [],
      tab: { kind: "terminal", key, tabId: tab.id, computerId: at.computerId, spaceId: at.spaceId },
      session: undefined,
    };
  });

/** Every open tab: terminals on every computer (this one first), then chats. Sidebar order. */
export const useOpenItems = (): readonly LiveItem[] => {
  const world = useWorld();
  const remote = useComputers();
  const workspaces = useAllWorkspaces();
  const chats = useChatTabs();
  const factsOf = useFactsByComputer();

  const order = orderedComputers(world.computers).map((computer) => computer.id);
  const terminals = Object.entries(workspaces)
    .flatMap(([key, workspace]) => {
      const at = workspaceComputer(key, remote);
      const computerId = order.find((id) => id === at?.computerId);
      if (!at || !computerId || workspace.tabs.length === 0) return [];
      return [
        { rank: order.indexOf(computerId) * 2 + (at.spaceId ? 1 : 0), key, workspace, at: { ...at, computerId } },
      ];
    })
    .toSorted((a, b) => a.rank - b.rank)
    .flatMap(({ key, workspace, at }) => terminalItems(world, key, workspace, at, factsOf(at.computerId)));

  const open = chats
    .filter((chat) => chat.open)
    .map((chat): LiveItem => ({
      id: `chat:${chat.id}`,
      kind: "chat",
      title: chat.title,
      computerId: chat.computerId,
      projectId: chat.projectId,
      status: chat.status,
      harness: chat.harness ?? undefined,
      branch: null,
      mark: chat.harness ? <HarnessIcon harness={chat.harness} /> : <MessageSquare />,
      sessionIds: chat.sessionId ? [chat.sessionId] : [],
      spaceIds: chat.spaceId ? [chat.spaceId] : [],
      tab: { kind: "chat", id: chat.id },
      session: undefined,
    }));

  return [...terminals, ...open];
};

/** Sessions name their harness by id or by display name ("Claude Code"); icons need the id. */
const harnessOf = (name: string | null): Harness | undefined => {
  if (!name) return undefined;
  if (isHarness(name)) return name;
  if (name === "claude") return "claude-code";
  return (Object.keys(harnessNames) as Harness[]).find((id) => harnessNames[id] === name);
};

const sessionItem = (session: Session, spaceIds: readonly string[]): LiveItem => {
  const harness = harnessOf(session.harness);
  return {
    id: `session:${session.id}`,
    kind: session.kind === "chat" ? "chat" : session.kind === "agent" ? "agent" : "terminal",
    title: session.title,
    computerId: session.computerId,
    projectId: session.projectId,
    status: session.status,
    harness,
    branch: session.branch,
    mark: harness ? (
      <HarnessIcon harness={harness} />
    ) : session.kind === "chat" ? (
      <MessageSquare />
    ) : (
      <Terminal aria-label="Shell" />
    ),
    sessionIds: [session.id],
    spaceIds,
    tab: undefined,
    session,
  };
};

/** Open tabs plus every other session the computers report, without duplicates. */
export const useAllItems = (): readonly LiveItem[] => {
  const world = useWorld();
  const open = useOpenItems();
  const seen = new Set(open.flatMap((item) => item.sessionIds));
  const rest = world.sessions
    .filter((session) => !seen.has(session.id))
    .map((session) =>
      sessionItem(
        session,
        world.spaces.filter((space) => space.sessionIds.includes(session.id)).map((space) => space.id),
      ),
    );
  return [...open, ...rest];
};

/** Whether an item belongs to the place the sidebar is scoped to. */
export const itemInScope = (world: WorldSnapshot, scope: Scope, item: LiveItem) => {
  switch (scope.kind) {
    case "all":
      return true;
    case "computer":
      return item.computerId === scope.computerId;
    case "project":
      return item.projectId === scope.projectId;
    case "space": {
      if (item.spaceIds.includes(scope.spaceId)) return true;
      const space = world.spaces.find((candidate) => candidate.id === scope.spaceId);
      if (!space) return false;
      if (item.projectId !== null && space.projectIds.includes(item.projectId)) return true;
      return item.sessionIds.some((id) => space.sessionIds.includes(id));
    }
  }
};

export const useEffectiveScope = () => resolveScope(useWorld(), useScope());

export const isRunning = (item: LiveItem) => item.status === "working";
export const needsAttention = (item: LiveItem) => item.status === "needs-you" || item.status === "failed";

/** Opens an item: its tab if it has one, otherwise attaches the running session. */
export const openItem = (router: Router, item: LiveItem) => {
  if (item.tab) return openSessionTab(router, item.tab);
  const session = item.session;
  if (!session) return;
  const state = computersPort().snapshot();
  for (const ref of liveSpaces(state)) {
    const terminal = ref.world.terminals.find((entry) => entry.sessionId === session.id);
    if (!terminal || !ref.space.tabs.some((tab) => tab.terminals.includes(terminal.address))) continue;
    openLiveTerminal(liveWorkspaceKey(ref.id), terminal);
    void router.navigate({ to: "/spaces/$spaceId", params: { spaceId: ref.id } });
    return;
  }
  const terminal = liveSpaces(state)
    .flatMap((ref) => ref.world.terminals)
    .find((entry) => entry.sessionId === session.id);
  if (!terminal) return;
  openLiveTerminal(workspaceKeyOf(session.computerId), terminal);
  void router.navigate({ to: "/computers/$computerId", params: { computerId: session.computerId } });
};
