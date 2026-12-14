import type { ComputerId } from "@mos/contracts";
import { toast } from "@mos/ui/lib/toast";

import { chatTab, newChatTab, setDraft, setDraftPlace } from "../chat/tabs";
import { newAppDraft } from "./place";

export const openNewAppChat = <Result>(
  computerId: ComputerId,
  show: (tabId: string) => Result,
  idea?: string,
): Result | false => {
  const place = { computerId, projectId: null, spaceId: null };
  const tab = newChatTab(place);
  if (!tab) {
    toast({ title: "Too many open chats", body: "Archive a chat before starting another.", tone: "info" });
    return false;
  }
  const current = chatTab(tab.id);
  if (current && (current.computerId !== computerId || current.projectId !== null || current.spaceId !== null)) {
    setDraftPlace(tab.id, place);
  }
  setDraft(tab.id, newAppDraft(idea));
  return show(tab.id);
};
