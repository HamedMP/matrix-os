import type { ComputerId } from "@mos/contracts";
import { toast } from "@mos/ui/lib/toast";
import type { useRouter } from "@tanstack/react-router";

import { showChat } from "../chat/open";
import { newChatTab, setDraft } from "../chat/tabs";
import { newAppDraft } from "./place";

export const openNewAppChat = (router: ReturnType<typeof useRouter>, computerId: ComputerId, idea?: string) => {
  const tab = newChatTab({ computerId, projectId: null, spaceId: null });
  if (!tab) {
    toast({ title: "Too many open chats", body: "Archive a chat before starting another.", tone: "info" });
    return Promise.resolve();
  }
  setDraft(tab.id, newAppDraft(idea));
  return showChat(router, tab.id);
};
