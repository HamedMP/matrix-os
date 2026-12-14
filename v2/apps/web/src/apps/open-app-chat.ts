import type { ComputerId } from "@mos/contracts";
import type { useRouter } from "@tanstack/react-router";

import { showChat } from "../chat/open";
import { newChatTab, setDraft } from "../chat/tabs";
import { newAppDraft } from "./place";

export const openNewAppChat = (router: ReturnType<typeof useRouter>, computerId: ComputerId, idea?: string) => {
  const tab = newChatTab({ computerId, projectId: null, spaceId: null });
  setDraft(tab.id, newAppDraft(idea));
  return showChat(router, tab.id);
};
