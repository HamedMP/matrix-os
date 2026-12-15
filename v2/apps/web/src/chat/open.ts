import { findLiveSpace, hostComputers, type WorldSnapshot } from "@mos/client";
import type { ProjectId, SessionId } from "@mos/contracts";
import { toast } from "@mos/ui/lib/toast";
import type { useRouter } from "@tanstack/react-router";

import { placeOfMatch } from "../keyboard/navigation";
import { currentScope, resolveScope } from "../library/scope";
import { chatTab, newChatTab, reopenChatTab, tabOfSession } from "./tabs";

type Router = ReturnType<typeof useRouter>;

export const thisComputer = (world: WorldSnapshot) =>
  world.computers.find((computer) => computer.isThisComputer) ?? world.computers[0];

export const showChat = (router: Router, tabId: string) => {
  reopenChatTab(tabId);
  return router.navigate({ to: "/chats/$tabId", params: { tabId } });
};

export const openChatSession = (router: Router, sessionId: SessionId) => {
  const tab = tabOfSession(sessionId);
  if (!tab) return false;
  void showChat(router, tab.id);
  return true;
};

export const openNewChat = (router: Router, world: WorldSnapshot, project?: ProjectId | null) => {
  const match = router.state.matches.at(-1);
  const scope = resolveScope(world, currentScope());
  const place = scope.kind === "all" ? placeOfMatch(match) : scope;
  const viewing = match?.routeId === "/chats/$tabId" ? chatTab(match.params.tabId) : undefined;
  const spaceId =
    place?.kind === "space" ? place.spaceId : !project && scope.kind === "all" ? (viewing?.spaceId ?? null) : null;
  const space = world.spaces.find((s) => s.id === spaceId);
  const spaceTarget =
    space?.startIn?.computerId ??
    (spaceId ? findLiveSpace(hostComputers().snapshot(), spaceId)?.computer.id : undefined);
  const preferred = place?.kind === "computer" ? place.computerId : (spaceTarget ?? viewing?.computerId);
  const projectId =
    project !== undefined
      ? project
      : place?.kind === "project"
        ? place.projectId
        : spaceTarget
          ? null
          : space?.projectIds.length === 1
            ? (space.projectIds[0] ?? null)
            : scope.kind === "all"
              ? (viewing?.projectId ?? null)
              : null;
  const locations = world.projects.find((p) => p.id === projectId)?.locations ?? [];
  const linked =
    locations.find((l) => l.computerId === preferred) ??
    locations.find((l) => world.computers.some((c) => c.id === l.computerId && c.reachability === "online")) ??
    locations[0];
  const computerId =
    place?.kind === "computer" ? place.computerId : (linked?.computerId ?? preferred ?? thisComputer(world)?.id);
  if (!computerId) return;
  const tab = newChatTab({ computerId, spaceId, projectId });
  if (!tab) {
    toast({ title: "Too many open chats", body: "Archive a chat before starting another.", tone: "info" });
    return;
  }
  void showChat(router, tab.id);
};
