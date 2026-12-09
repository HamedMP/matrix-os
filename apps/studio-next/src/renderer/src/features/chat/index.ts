import { Globe, History, MessageSquare } from "lucide-react";
import { defineFeature, type ShellContext } from "@/platform/feature";
import { notify } from "@/platform/notifications";
import { useWorkspace } from "@/platform/workspace";
import { useComputerFilter } from "@/shell/computer-filter";
import { chatErrorMessage } from "./api";
import { ChatSurface } from "./ChatSurface";
import { ChatHistoryPanel, useChatSessionRows } from "./history";
import { chatApi, loadDetail, setDetail, useChatStore } from "./store";
import { activeRun } from "./transcript";

/**
 * Chat (core journey 2): new chat with every harness and model, streaming transcript with tool
 * calls, approvals, stop, retry, history and resume, master chats. Figma 3b.2–3b.5, 4.2, 5.1.
 */
const openNewChat = (ctx: ShellContext, computer: string | null) =>
  ctx.openTab({ kind: "chat", title: "New chat", computer, params: {} });

const activeChat = () => {
  const state = useWorkspace.getState();
  const tab = state.tabs.find((candidate) => candidate.id === state.activeTabId);
  return tab?.kind === "chat" && typeof tab.params.chatId === "string" ? { tab, chatId: tab.params.chatId } : null;
};

async function openMaster(ctx: ShellContext) {
  const existing = useWorkspace.getState().tabs.find((tab) => tab.kind === "chat" && typeof tab.params.master === "string");
  if (existing) {
    useWorkspace.getState().activateTab(existing.id);
    return;
  }
  try {
    const result = await chatApi(ctx.client, "primary").ensureMaster("global");
    setDetail("primary", { record: result.record, messages: [], turns: [], runs: [], activities: [] });
    void loadDetail(ctx.client, "primary", result.record.chat.id);
    ctx.openTab({ kind: "chat", title: "Matrix", computer: "primary", params: { chatId: result.record.chat.id, master: "global" } });
  } catch (error: unknown) {
    notify({ tone: "error", title: "Couldn't open the master chat", body: chatErrorMessage(error) });
  }
}

export default defineFeature({
  id: "chat",
  surfaces: {
    chat: { icon: MessageSquare, component: ChatSurface },
  },
  commands: [
    {
      id: "chat.new", title: "New chat", keys: "mod+n", group: "Chat",
      run: (ctx) => { openNewChat(ctx, useComputerFilter.getState().slot ?? ctx.computers[0]?.slot ?? "primary"); },
    },
    { id: "chat.master", title: "Open master chat", group: "Chat", run: (ctx) => openMaster(ctx) },
    { id: "chat.history", title: "Chat history", keys: "mod+shift+h", group: "Chat", run: (ctx) => ctx.toggleRightPanel("chat.history") },
    { id: "chat.filter", title: "Search chats", group: "Chat", hidden: true, run: (ctx) => ctx.toggleRightPanel("chat.history") },
    {
      id: "chat.stop", title: "Stop the running chat", group: "Chat",
      enabled: () => {
        const chat = activeChat();
        const detail = chat ? useChatStore.getState().details[chat.chatId]?.detail : undefined;
        return Boolean(detail && activeRun(detail));
      },
      run: async (ctx) => {
        const chat = activeChat();
        const entry = chat ? useChatStore.getState().details[chat.chatId] : undefined;
        const run = entry ? activeRun(entry.detail) : undefined;
        if (!chat || !entry || !run) return;
        await chatApi(ctx.client, entry.slot).cancelRun(chat.chatId, run.id);
        void loadDetail(ctx.client, entry.slot, chat.chatId);
      },
    },
  ],
  sessions: { id: "chat", useRows: useChatSessionRows },
  rightPanels: [{ id: "chat.history", title: "Chats", component: ChatHistoryPanel }],
  newTab: [
    { id: "chat.new-tab", label: "Chat", icon: MessageSquare, order: 20, hint: "⌘N", run: (ctx, computer) => { openNewChat(ctx, computer); } },
    { id: "chat.master-tab", label: "Master chat", icon: Globe, order: 21, run: (ctx) => { void openMaster(ctx); } },
    { id: "chat.history-tab", label: "Chat history", icon: History, order: 22, run: (ctx) => ctx.toggleRightPanel("chat.history") },
  ],
});
