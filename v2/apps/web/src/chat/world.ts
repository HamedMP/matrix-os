import { hostComputers, withComputers, findLiveSpace, type MatrixClient, type WorldSnapshot } from "@mos/client";
import { AccountId, type Session } from "@mos/contracts";

import { currentScope } from "../library/scope";
import { placeOfMatch } from "../keyboard/navigation";
import { router } from "../router";
import { chats } from "./live";
import {
  adoptSessions,
  chatTab,
  chatTabs,
  setDraftPlace,
  subscribeChatTabs,
  unlinkSavedChat,
  type ChatTab,
} from "./tabs";

const localAccount = AccountId.parse("acc_local");

const asSession = (tab: ChatTab & { readonly sessionId: NonNullable<ChatTab["sessionId"]> }): Session => ({
  id: tab.sessionId,
  computerId: tab.computerId,
  projectId: tab.projectId,
  kind: "chat",
  title: tab.title,
  harness: tab.harness,
  accountId: localAccount,
  branch: null,
  status: tab.status,
  updatedAt: tab.updatedAt,
});

const merge = (world: WorldSnapshot, tabs: readonly ChatTab[]): WorldSnapshot => {
  const started = tabs.flatMap((tab) => (tab.sessionId ? [{ ...tab, sessionId: tab.sessionId }] : []));
  if (started.length === 0) return world;
  const known = new Set(world.projects.map((project) => project.id));
  const sessions = started.map((tab) =>
    asSession({ ...tab, projectId: tab.projectId && known.has(tab.projectId) ? tab.projectId : null }),
  );
  const spaces = world.spaces.map((space) => {
    const linked = started.filter((tab) => tab.spaceId === space.id && !space.sessionIds.includes(tab.sessionId));
    return linked.length === 0
      ? space
      : { ...space, sessionIds: [...space.sessionIds, ...linked.map((tab) => tab.sessionId)] };
  });
  return { ...world, sessions: [...world.sessions, ...sessions], spaces };
};

const initialPlace = (world: WorldSnapshot, tab: ChatTab) => {
  const scope = currentScope();
  const match = router.state.matches.at(-1);
  const place = placeOfMatch(match);
  const viewing = match?.routeId === "/chats/$tabId" ? chatTab(match.params.tabId) : undefined;
  const space = world.spaces.find((s) => s.id === tab.spaceId);
  const project = world.projects.find((p) => p.id === tab.projectId);
  const location =
    project?.locations.find((l) => l.computerId === tab.computerId) ??
    project?.locations.find((l) => world.computers.some((c) => c.id === l.computerId && c.reachability === "online")) ??
    project?.locations[0];
  const spaceComputer =
    space?.startIn?.computerId ??
    (tab.spaceId ? findLiveSpace(hostComputers().snapshot(), tab.spaceId)?.computer.id : undefined);
  const scoped =
    scope.kind === "computer"
      ? scope.computerId
      : scope.kind === "space"
        ? spaceComputer
        : scope.kind === "project"
          ? location?.computerId
          : undefined;
  const computerId =
    scoped ??
    (place?.kind === "computer" ? place.computerId : undefined) ??
    spaceComputer ??
    location?.computerId ??
    viewing?.computerId ??
    tab.computerId;
  const projectId =
    project?.locations.some((l) => l.computerId === computerId) && !(space?.startIn && scope.kind === "space")
      ? project.id
      : null;
  return { computerId, projectId };
};

const observePlaces = (client: MatrixClient) => {
  const computers = hostComputers();
  const places = withComputers(client, computers);
  let known = new Set(chatTabs().map((tab) => tab.id));
  const stopTabs = subscribeChatTabs(() => {
    const next = chatTabs();
    const added = next.filter((tab) => !tab.sessionId && !known.has(tab.id));
    known = new Set(next.map((tab) => tab.id));
    for (const tab of added) {
      const target = initialPlace(places.snapshot(), tab);
      if (target.computerId !== tab.computerId || target.projectId !== tab.projectId) setDraftPlace(tab.id, target);
    }
  });
  let online = "";
  let revision = 0;
  const stopComputers = computers.subscribe(() => {
    const state = computers.snapshot();
    const ids = state.computers
      .filter((c) => state.tunnels[c.id]?.state === "online")
      .map((c) => c.id)
      .toSorted()
      .join(",");
    if (ids === online) return;
    online = ids;
    const generation = ++revision;
    const here = client.snapshot().computers.find((c) => c.isThisComputer);
    if (!here || !online) return;
    void chats.listSessions(here.id).then((sessions) => {
      if (revision === generation) adoptSessions(sessions);
    });
  });
  return () => {
    stopTabs();
    stopComputers();
  };
};

export const withChats = (client: MatrixClient): MatrixClient => {
  let observers = 0;
  let stop: (() => void) | undefined;
  let base: WorldSnapshot | null = null;
  let tabs: readonly ChatTab[] | null = null;
  let merged: WorldSnapshot | null = null;
  const snapshot = () => {
    const world = client.snapshot();
    const current = chatTabs();
    if (merged && world === base && current === tabs) return merged;
    base = world;
    tabs = current;
    merged = merge(world, current);
    return merged;
  };
  return {
    ...client,
    dispatch: (command) => {
      if (command.type !== "unlinkSession") return client.dispatch(command);
      const result = client.dispatch(command);
      if (!result.ok && result.error !== "not-found") return result;
      return unlinkSavedChat(command.sessionId, command.spaceId) ? { ok: true } : result;
    },
    snapshot,
    subscribe: (onChange) => {
      if (observers++ === 0) stop = observePlaces(client);
      const stopWorld = client.subscribe(onChange);
      const stopTabs = subscribeChatTabs(onChange);
      return () => {
        if (--observers === 0) stop?.();
        stopWorld();
        stopTabs();
      };
    },
  };
};
