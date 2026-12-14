import type { WorldSnapshot } from "@mos/client";
import type { ComputerId, SpaceId } from "@mos/contracts";
import type { useRouter } from "@tanstack/react-router";

import { showChat } from "../chat/open";
import { chatTabs, closeChatTab } from "../chat/tabs";
import { placeOfMatch } from "../keyboard/navigation";
import { thisComputer, workspaceKeyOf } from "./actions";
import { requestClose } from "./end-terminal";
import { selectTab, workspaceOf } from "./store";
import { panesOf } from "./tree";

type Router = ReturnType<typeof useRouter>;

export type SessionTab =
  | {
      readonly kind: "terminal";
      readonly key: string;
      readonly tabId: string;
      readonly computerId: ComputerId;
      /** Set when the tab belongs to a live Space from another computer. */
      readonly spaceId?: SpaceId | undefined;
    }
  | { readonly kind: "chat"; readonly id: string };

let visible: readonly SessionTab[] | undefined;

/** The sidebar publishes the tabs it shows, so ⌥1–9 and closing pick the same order and scope. */
export const publishVisibleTabs = (tabs: readonly SessionTab[]) => {
  visible = tabs;
};

export const sessionTabs = (world: WorldSnapshot): readonly SessionTab[] => {
  if (visible) return visible;
  const computer = thisComputer(world);
  const terminals: SessionTab[] = computer
    ? workspaceOf(workspaceKeyOf(computer.id)).tabs.map((tab) => ({
        kind: "terminal",
        key: workspaceKeyOf(computer.id),
        tabId: tab.id,
        computerId: computer.id,
      }))
    : [];
  const chats: SessionTab[] = chatTabs()
    .filter((tab) => tab.open)
    .map((tab) => ({ kind: "chat", id: tab.id }));
  return [...terminals, ...chats];
};

const viewedChat = (router: Router) => {
  const match = router.state.matches.at(-1);
  const tabId: unknown = match?.routeId === "/chats/$tabId" ? Reflect.get(match.params, "tabId") : undefined;
  return typeof tabId === "string" ? tabId : undefined;
};

export const activeSessionTab = (router: Router, world: WorldSnapshot): SessionTab | undefined => {
  const chat = viewedChat(router);
  if (chat) return { kind: "chat", id: chat };
  const match = router.state.matches.at(-1);
  const place = placeOfMatch(match);
  if (place?.kind !== "computer" || Reflect.get(match?.search ?? {}, "view") !== undefined) return undefined;
  if (!world.computers.some((computer) => computer.id === place.computerId)) return undefined;
  const key = workspaceKeyOf(place.computerId);
  const selected = workspaceOf(key).selected;
  return selected ? { kind: "terminal", key, tabId: selected, computerId: place.computerId } : undefined;
};

export const openSessionTab = (router: Router, tab: SessionTab) => {
  if (tab.kind === "chat") return void showChat(router, tab.id);
  selectTab(tab.key, tab.tabId);
  if (tab.spaceId) return void router.navigate({ to: "/spaces/$spaceId", params: { spaceId: tab.spaceId } });
  void router.navigate({ to: "/computers/$computerId", params: { computerId: tab.computerId } });
};

export const closeSessionTab = (router: Router, world: WorldSnapshot, tab: SessionTab) => {
  if (tab.kind === "terminal") {
    const found = workspaceOf(tab.key).tabs.find((entry) => entry.id === tab.tabId);
    if (found) requestClose(tab.key, panesOf(found.tree));
    return;
  }
  const order = sessionTabs(world);
  const index = order.findIndex((entry) => entry.kind === "chat" && entry.id === tab.id);
  const active = activeSessionTab(router, world);
  closeChatTab(tab.id);
  if (active?.kind !== "chat" || active.id !== tab.id) return;
  const next = sessionTabs(world)[Math.min(index, order.length - 2)];
  if (next) openSessionTab(router, next);
  else void router.navigate({ to: "/" });
};
