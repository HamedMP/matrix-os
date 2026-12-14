import type { MatrixClient, WorldSnapshot } from "@mos/client";
import { AccountId, type Session } from "@mos/contracts";

import { chatTabs, subscribeChatTabs, type ChatTab } from "./tabs";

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

export const withChats = (client: MatrixClient): MatrixClient => {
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
    snapshot,
    subscribe: (onChange) => {
      const stopWorld = client.subscribe(onChange);
      const stopTabs = subscribeChatTabs(onChange);
      return () => {
        stopWorld();
        stopTabs();
      };
    },
  };
};
