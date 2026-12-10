import { Globe, History, MessageSquare } from "lucide-react";
import { formatKeys, IS_MAC } from "@/platform/keys";
import { defineFeature, type ShellContext } from "@/platform/feature";
import { useWorkspace } from "@/platform/workspace";
import { useComputerFilter } from "@/shell/computer-filter";
import { ChatChangesPanel, useChatChangesCount } from "./ChangesPanel";
import { openAttachPicker } from "./ChatComposer";
import { ChatSurface } from "./ChatSurface";
import { ChatHistoryPanel, ChatSync, useChatSessionRows } from "./history";
import { ensureMasterTabFirst, isMasterTab, MasterTabBoot } from "./master";
import { ChatMenuHost, renameChatDialog } from "./menu";
import { chatApi, loadDetail, useChatStore } from "./store";
import { activeRun } from "./transcript";

/**
 * Chat (core journey 2): the master chat first (5.1), new chat with every harness and model,
 * streaming transcript with tool calls and diffs, approvals, stop, retry, attachments, history
 * with Archived and resume, chat row menus (L10.1). Figma 3b.2–3b.5, 4.2, 5.1, L10.1.
 *
 * Other features open a chat with `ctx.openTab({ kind: "chat", computer, params: { projectId? } })`
 * (a project's "New chat"), or run `chat.new`. Sidebar rows can open the L10.1 menu with
 * `openChatMenu` from `./menu`.
 */
const openNewChat = (ctx: ShellContext, computer: string | null, projectId?: string) =>
  ctx.openTab({ kind: "chat", title: "New chat", computer, params: projectId ? { projectId } : {} });

const activeChat = () => {
  const state = useWorkspace.getState();
  const tab = state.tabs.find((candidate) => candidate.id === state.activeTabId);
  return tab?.kind === "chat" && typeof tab.params.chatId === "string" ? { tab, chatId: tab.params.chatId } : null;
};

function openMaster() {
  ensureMasterTabFirst();
  const master = useWorkspace.getState().tabs.find(isMasterTab);
  if (master) useWorkspace.getState().activateTab(master.id);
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
    { id: "chat.master", title: "Open master chat", group: "Chat", run: () => openMaster() },
    { id: "chat.history", title: "Chat history", keys: "mod+shift+h", group: "Chat", run: (ctx) => ctx.toggleRightPanel("chat.history") },
    { id: "chat.filter", title: "Search chats", group: "Chat", hidden: true, run: (ctx) => ctx.toggleRightPanel("chat.history") },
    { id: "chat.changes", title: "Show this chat's changes", group: "Chat", run: (ctx) => ctx.toggleRightPanel("chat.changes") },
    {
      id: "chat.attach", title: "Attach files", group: "Chat",
      enabled: (ctx) => ctx.activeTab?.kind === "chat",
      run: (ctx) => { if (!openAttachPicker()) ctx.notify({ tone: "info", title: "Open a chat to attach files" }); },
    },
    {
      id: "chat.rename", title: "Rename chat", group: "Chat",
      enabled: () => Boolean(activeChat()),
      run: () => {
        const chat = activeChat();
        const entry = chat ? useChatStore.getState().details[chat.chatId] : undefined;
        if (entry && !isMasterTab(chat!.tab)) renameChatDialog({ slot: entry.slot, record: entry.detail.record });
      },
    },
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
        try {
          await chatApi(ctx.client, entry.slot).cancelRun(chat.chatId, run.id);
        } catch (error: unknown) {
          console.warn("[chat] stop failed", error instanceof Error ? error.name : "UnknownError");
          ctx.notify({ tone: "error", title: "Couldn't stop" });
        }
        void loadDetail(ctx.client, entry.slot, chat.chatId);
      },
    },
  ],
  sessions: { id: "chat", useRows: useChatSessionRows },
  rightPanels: [
    { id: "chat.history", title: "Chats", component: ChatHistoryPanel },
    { id: "chat.changes", title: "Changes", component: ChatChangesPanel, useCount: useChatChangesCount },
  ],
  newTab: [
    { id: "chat.new-tab", label: "Chat", icon: MessageSquare, order: 20, hint: formatKeys("mod+n", IS_MAC), run: (ctx, computer) => { openNewChat(ctx, computer); } },
    { id: "chat.master-tab", label: "Master chat", icon: Globe, order: 21, run: () => openMaster() },
    { id: "chat.history-tab", label: "Chat history", icon: History, order: 22, run: (ctx) => ctx.toggleRightPanel("chat.history") },
  ],
  overlays: [MasterTabBoot, ChatSync, ChatMenuHost],
});
