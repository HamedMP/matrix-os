import { liveSpaces, type ComputersState, type WorldSnapshot } from "@mos/client";
import type {
  AccountId,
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
import { toast } from "@mos/ui/lib/toast";
import type { Status } from "@mos/ui/components/status";
import type { useRouter } from "@tanstack/react-router";
import { MessageSquare, Terminal } from "lucide-react";
import { type ReactNode } from "react";

import { openChatSession } from "../chat/open";
import { useChatTabs } from "../chat/tabs";
import { liveWorkspaceKey, openLiveTerminal } from "../computers/open-live";
import { computersPort, useComputers } from "../computers/use-computers";
import { workspaceKeyOf } from "../terminal/actions";
import { factsFor, harnessOf, home, paneAgent, paneCwd, paneName } from "../terminal/facts";
import { SessionMark } from "../terminal/marks";
import { openSessionTab, type SessionTab } from "../terminal/session-tabs";
import { useAllWorkspaces, type Workspace } from "../terminal/store";
import { panesOf } from "../terminal/tree";
import { useWorld } from "../world";
import { useFactsByComputer, workspaceComputer } from "./live-facts";
import { resolveScope, useScope, type Scope } from "./scope";

export { useFactsByComputer } from "./live-facts";

type Router = ReturnType<typeof useRouter>;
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
      const inside = here === root || here.startsWith(root === "/" ? root : `${root}/`);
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
  readonly accountId: AccountId | null;
  readonly updatedAt: string | null;
  readonly cwd: string | null;
  readonly parentId: SessionId | null;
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
    const cwd = paneCwd(pane, paneFacts) ?? null;
    const session = world.sessions.find((entry) => entry.computerId === at.computerId && entry.id === pane?.sessionId);
    const project = projectAt(world, at.computerId, cwd ?? undefined);
    const sessionIds = panesOf(tab.tree).flatMap((paneId) => workspace.panes[paneId]?.sessionId ?? []);
    return {
      id: `terminal:${key}:${tab.id}`,
      kind: agent ? "agent" : "terminal",
      title: paneName(pane, paneFacts),
      computerId: at.computerId,
      projectId: project?.id ?? session?.projectId ?? null,
      status: agent?.status ?? "idle",
      harness: agent?.harness,
      branch: session?.branch ?? null,
      accountId: session?.accountId ?? null,
      updatedAt: session?.updatedAt ?? null,
      cwd,
      parentId: null,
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
    .map((chat): LiveItem => {
      const session = world.sessions.find(
        (entry) => entry.id === chat.sessionId && entry.computerId === chat.computerId,
      );
      return {
        id: `chat:${chat.id}`,
        kind: "chat",
        title: chat.title,
        computerId: chat.computerId,
        projectId: chat.projectId,
        status: chat.status,
        harness: chat.harness ?? undefined,
        branch: session?.branch ?? null,
        accountId: session?.accountId ?? null,
        updatedAt: chat.updatedAt,
        cwd: null,
        parentId: null,
        mark: chat.harness ? <HarnessIcon harness={chat.harness} /> : <MessageSquare />,
        sessionIds: chat.sessionId ? [chat.sessionId] : [],
        spaceIds: chat.spaceId ? [chat.spaceId] : [],
        tab: { kind: "chat", id: chat.id },
        session,
      };
    });

  return [...terminals, ...open];
};

const sessionItem = (
  session: Session,
  spaceIds: readonly string[],
  world: WorldSnapshot,
  remote: ComputersState,
): LiveItem => {
  const snapshot = remote.live[session.computerId]?.world;
  const terminal = snapshot?.terminals.find((entry) => entry.sessionId === session.id);
  const cwd = terminal?.cwd ?? null;
  const parentId = snapshot?.terminals.find((entry) => entry.address === terminal?.parent)?.sessionId ?? null;
  const harness = harnessOf(session.harness);
  return {
    id: `session:${session.id}`,
    kind: session.kind === "chat" ? "chat" : session.kind === "agent" ? "agent" : "terminal",
    title: session.title,
    computerId: session.computerId,
    projectId: session.projectId ?? projectAt(world, session.computerId, cwd ?? undefined)?.id ?? null,
    status: session.status,
    harness,
    branch: session.branch,
    accountId: session.accountId,
    updatedAt: session.updatedAt,
    cwd,
    parentId,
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
  const remote = useComputers();
  const seen = new Set(open.flatMap((item) => item.sessionIds));
  const inSpaces = (ids: readonly SessionId[]) =>
    world.spaces.filter((space) => ids.some((id) => space.sessionIds.includes(id))).map((space) => space.id);
  const rest = world.sessions
    .filter((session) => !seen.has(session.id))
    .map((session) => sessionItem(session, inSpaces([session.id]), world, remote));
  return [
    ...open.map((item) => {
      const reported = item.sessionIds.flatMap((id) => world.sessions.find((session) => session.id === id) ?? []);
      const primary = reported[0];
      const model = primary ? sessionItem(primary, [], world, remote) : undefined;
      return {
        ...item,
        cwd: item.cwd ?? model?.cwd ?? null,
        parentId: model?.parentId ?? null,
        projectId: item.projectId ?? model?.projectId ?? null,
        spaceIds: [...new Set([...item.spaceIds, ...inSpaces(item.sessionIds)])],
      };
    }),
    ...rest,
  ];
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
  if (session.kind === "chat" && openChatSession(router, session.id)) return;
  const state = computersPort().snapshot();
  for (const ref of liveSpaces(state)) {
    if (ref.computer.id !== session.computerId) continue;
    const terminal = ref.world.terminals.find((entry) => entry.sessionId === session.id);
    if (!terminal || !ref.space.tabs.some((tab) => tab.terminals.includes(terminal.address))) continue;
    openLiveTerminal(liveWorkspaceKey(ref.id), terminal);
    void router.navigate({ to: "/spaces/$spaceId", params: { spaceId: ref.id } });
    return;
  }
  const terminal = state.live[session.computerId]?.world.terminals.find((entry) => entry.sessionId === session.id);
  if (!terminal) {
    toast({
      title: "This session is unavailable",
      tone: "failed",
      action: { label: "Retry", onSelect: () => openItem(router, item) },
    });
    return;
  }
  openLiveTerminal(workspaceKeyOf(session.computerId), terminal);
  void router.navigate({ to: "/computers/$computerId", params: { computerId: session.computerId } });
};
