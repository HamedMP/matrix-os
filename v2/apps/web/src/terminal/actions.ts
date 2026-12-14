import { isLiveSpaceId, type WorldSnapshot } from "@mos/client";
import type { useRouter } from "@tanstack/react-router";

import { newLiveTab } from "../computers/new-live-tab";
import { placeOfMatch } from "../keyboard/navigation";
import { focusedRemote } from "../computers/focused";
import { currentScope, startTarget } from "../library/scope";
import { currentMode } from "../mode";
import { lookPreference } from "./looks";
import { openTab, workspaceOf } from "./store";

type Router = ReturnType<typeof useRouter>;

export const terminalAppId = "terminal";

export const thisComputer = (world: WorldSnapshot) => world.computers.find((computer) => computer.isThisComputer);

export const workspaceKeyOf = (computerId: string) => `computer:${computerId}`;

let lookPending = false;
const lookListeners = new Set<() => void>();

export const lookQuestionPending = () => lookPending;

export const subscribeLookQuestion = (listener: () => void) => {
  lookListeners.add(listener);
  return () => lookListeners.delete(listener);
};

export const askLookQuestion = () => {
  lookPending = true;
  for (const listener of lookListeners) listener();
};

export const answerLookQuestion = (key: string) => {
  lookPending = false;
  for (const listener of lookListeners) listener();
  if (workspaceOf(key).tabs.length === 0) openTab(key);
};

export const newTerminal = (router: Router, world: WorldSnapshot, openTerminalApp: () => void) => {
  const place = placeOfMatch(router.state.matches.at(-1));
  const scope = place?.kind === "space" ? place : currentScope();
  if (currentMode() !== "desktop" && scope.kind === "space" && isLiveSpaceId(scope.spaceId))
    return void newLiveTab(router, scope.spaceId);
  const remote = currentMode() === "desktop" ? undefined : focusedRemote(router.state.location.pathname, world);
  const target = remote ? { computerId: remote.id, cwd: null } : startTarget(world, currentScope());
  if (!target) return;
  const key = workspaceKeyOf(target.computerId);
  if (currentMode() === "desktop") openTerminalApp();
  else {
    void router.navigate({ to: "/computers/$computerId", params: { computerId: target.computerId } });
  }
  if (!lookPreference().chosen && workspaceOf(key).tabs.length === 0) askLookQuestion();
  else openTab(key, { id: `pane-${crypto.randomUUID()}`, sessionId: null, title: "", cwd: target.cwd });
};
