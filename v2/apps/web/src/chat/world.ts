import { hostComputers, type MatrixClient, type WorldSnapshot } from "@mos/client";
import { AccountId, type Session } from "@mos/contracts";

import { chats } from "./live";
import { adoptSessions, chatTabs, subscribeChatTabs, unlinkSavedChat, type ChatTab } from "./tabs";

const localAccount = AccountId.parse("acc_local");

const asSession = (tab: ChatTab & { readonly sessionId: NonNullable<ChatTab["sessionId"]> }): Session => ({
  id: tab.sessionId,
  computerId: tab.computerId,
  projectId: tab.projectId,
  kind: "chat",
  title: tab.title,
  harness: tab.driver ?? tab.harness,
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

const observePlaces = (client: MatrixClient) => {
  const computers = hostComputers();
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
