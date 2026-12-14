import { findLiveSpace, type ComputersState, type TerminalsPort, type WorldSnapshot } from "@mos/client";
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
import { HarnessIcon, harnessNames, type Harness } from "@mos/ui/components/harness-icon";
import type { Status } from "@mos/ui/components/status";
import type { useRouter } from "@tanstack/react-router";
import { MessageSquare, Terminal } from "lucide-react";
import { useCallback, useMemo, useSyncExternalStore, type ReactNode } from "react";

import { useChatTabs } from "../chat/tabs";
import { withChildren } from "../computers/child-items";
import type { Lineage } from "../computers/live-model";
import { openLiveSession, openChildPane } from "../computers/open-live";
import { computersPort, useComputers } from "../computers/use-computers";

import { factsFor, harnessOf, home, paneAgent, paneCwd, paneName, withSessionAgents } from "../terminal/facts";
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

const workspaceComputer = (key: string, remote: ComputersState) => {
  if (key.startsWith("computer:"))
    return { computerId: key.slice("computer:".length), spaceId: undefined as SpaceId | undefined };
  if (!key.startsWith("space:")) return undefined;
  const spaceId = key.slice("space:".length);
  const ref = findLiveSpace(remote, spaceId);
  return ref ? { computerId: ref.computer.id, spaceId: ref.id } : undefined;
};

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
  const filled = useMemo(
    () => new Map([...map].map(([id, facts]) => [id, withSessionAgents(facts, world.sessions, remote, id)])),
    [map, world.sessions, remote],
  );
  return useCallback((computerId: string) => filled.get(computerId) ?? noFacts, [filled]);
};

const trimSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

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

export type LiveItem = Lineage & {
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

const useMountedItems = (factsOf: ReturnType<typeof useFactsByComputer>): readonly LiveItem[] => {
  const world = useWorld();
  const remote = useComputers();
  const workspaces = useAllWorkspaces();
  const chats = useChatTabs();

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

const sessionItem = (session: Session, spaceIds: readonly string[]): LiveItem => {
  const harness = harnessOf(session.harness);
  const lineage: Session & Lineage = session;
  return {
    ...(lineage.parentId ? { parentId: lineage.parentId } : {}),
    ...(lineage.childKind ? { childKind: lineage.childKind } : {}),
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

export const useAllItems = (): readonly LiveItem[] => {
  const world = useWorld();
  const factsOf = useFactsByComputer();
  const open = useMountedItems(factsOf);
  const remote = useComputers();
  const seen = new Set(open.flatMap((item) => item.sessionIds));
  const rest = world.sessions
    .filter((session) => !seen.has(session.id))
    .map((session) =>
      sessionItem(
        session,
        world.spaces.filter((space) => space.sessionIds.includes(session.id)).map((space) => space.id),
      ),
    );
  return withChildren([...open, ...rest], world, remote, factsOf);
};

export const useOpenItems = () => {
  const scope = useEffectiveScope();
  return useAllItems().filter(
    (item) => item.tab || (scope.kind !== "space" && (item.parentId || item.session?.id.startsWith("ses_live-"))),
  );
};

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

export const openItem = (router: Router, item: LiveItem) => {
  if (item.tab) return openSessionTab(router, item.tab);
  if (item.parentId && item.childKind && item.sessionIds[0] && !item.sessionIds[0].startsWith("ses_live-"))
    return openChildPane(router, item.computerId, item.sessionIds[0], item.title);
  const session = item.session;
  if (!session) return;
  openLiveSession(router, computersPort().snapshot(), session);
};
