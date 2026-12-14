import type { ComputerId } from "@mos/contracts";
import { toast } from "@mos/ui/lib/toast";

import { newChatTab, setDraft } from "../chat/tabs";
import { newAppDraft } from "./place";

export const openNewAppChat = <Result>(
  computerId: ComputerId,
  show: (tabId: string) => Result,
  idea?: string,
): Result | false => {
  const tab = newChatTab({ computerId, projectId: null, spaceId: null });
  if (!tab) {
    toast({ title: "Too many open chats", body: "Archive a chat before starting another.", tone: "info" });
    return false;
  }
  setDraft(tab.id, newAppDraft(idea));
  return show(tab.id);
};
