import type { WorldSnapshot } from "@mos/client";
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
  const computer = thisComputer(world);
  if (!computer) return;
  const place = placeOfMatch(router.state.matches.at(-1));
  const scope = resolveScope(world, currentScope());
  const spaceId = place?.kind === "space" ? place.spaceId : scope.kind === "space" ? scope.spaceId : undefined;
  const space = world.spaces.find((candidate) => candidate.id === spaceId);
  const projectId =
    place?.kind === "project"
      ? place.projectId
      : scope.kind === "project"
        ? scope.projectId
        : space?.projectIds.length === 1
          ? (space.projectIds[0] ?? null)
          : null;
  const current = router.state.matches.at(-1)?.params;
  const viewing =
    current && "tabId" in current && typeof current.tabId === "string" ? chatTab(current.tabId) : undefined;
  const tab = newChatTab({
    computerId: computer.id,
    projectId: project !== undefined ? project : (projectId ?? (space ? null : viewing?.projectId) ?? null),
    spaceId: space?.id ?? (project === undefined && !projectId ? (viewing?.spaceId ?? null) : null),
  });
  if (!tab) {
    toast({ title: "Too many open chats", body: "Archive a chat before starting another.", tone: "info" });
    return;
  }
  void showChat(router, tab.id);
};
