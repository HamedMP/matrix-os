import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { useTabs } from "../../stores/tabs";
import { focusApp } from "../desktop-shell/app-switching";

export type StudioChatRef = Readonly<Extract<StudioTabRef, { kind: "chat" }>>;
export type OpenStudioChatRef = (ref: StudioChatRef, title: string) => void;

export const openDesktopStudioChatRef: OpenStudioChatRef = (ref, title) => {
  const { tabs, openTabInstance } = useTabs.getState();
  const existing = tabs.find(({ kind, studioRef }) => kind === "chat" && studioRef?.kind === "chat"
    && studioRef.computerId === ref.computerId && studioRef.chatId === ref.chatId);
  const id = existing?.id ?? openTabInstance({ kind: "chat", title, chatId: ref.chatId, chatTitle: title,
    chatView: "conversation", studioRef: { ...ref }, closable: true });
  focusApp(id);
};
