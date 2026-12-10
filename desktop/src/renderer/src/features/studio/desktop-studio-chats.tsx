import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import { toast } from "sonner";
import {
  chatReadAction, chatRowFailureReason, chatRowStudioStatus, isChatUnread, mergeChatNavigationRecord, mergeChatReadState, registerStudioChatRowMenu, requestChatAction,
  setStudioChatRowHost, useChatDeleteConfirmation, type ChatMenuHandlers, type ChatNavigationRecord,
} from "@matrix-os/ui";
import { relativeAge, type SidebarChatSource } from "@matrix-os/ui/studio";
import { createCanonicalChatClient } from "../../lib/canonical-chat-client";
import type { ApiClient } from "../../lib/api";
import { canonicalChatRequestId } from "../chat/canonical-chat-submission";
import { DeleteConversationDialog } from "../chat/DeleteConversationDialog";
import { useDesktopRowFork } from "../chat/use-desktop-row-fork";
import { useWorkNavigation } from "../work/use-work-navigation";
import { useWorkRailMoves } from "../work/work-rail/use-work-rail-moves";

/** The sidebar reads at most this many chats (as Web Studio). */
const STUDIO_CHAT_LIMIT = 50;
const NO_MASTERS: ReadonlySet<string> = new Set();
const noExpand: Dispatch<SetStateAction<Record<string, boolean>>> = () => undefined;

/** A chat as a sidebar row: its status and age (Figma 3b.2), and the computer that owns it (L10.1 menu). */
export function sidebarChat(record: ChatNavigationRecord, computerId: string, now: number): SidebarChatSource {
  const updatedAt = record.chat.updatedAt;
  const meta = relativeAge(updatedAt, now);
  const failureReason = chatRowFailureReason(record);
  return {
    id: record.chat.id, title: record.chat.title || "New chat", status: chatRowStudioStatus(record, record.readState),
    ...(meta ? { meta } : {}), ...(updatedAt ? { updatedAt } : {}), ref: { kind: "chat", computerId, chatId: record.chat.id },
    // Until-reply snoozes wake on the agent's reply, never on the owner's activity: the gateway's reply time, as on Web.
    ...(record.lastReplyAt !== undefined ? { lastReplyAt: record.lastReplyAt } : {}),
    // Figma 97.9: the Inbox's red subline for a failed chat, reviewed copy from the latest run's failure, as on Web.
    ...(failureReason ? { failureReason } : {}),
  };
}

type StudioChatInputs = {
  computerId: string;
  api: ApiClient | null;
  runtimeSlot: string | null;
  authGeneration: number;
  projects: Parameters<typeof useWorkRailMoves>[0]["projects"];
  openChat: (chatId: string, title: string) => void;
  closeChatTabs: (chatId: string) => void;
  /** Master chats are tabs, never rows (5.1): they are not listed and get no row entries. */
  masterChatIds?: ReadonlySet<string>;
};

/**
 * Figma 3b.2 + L10.1 on Electron Studio: this computer's chats for the sidebar, from the same navigation store the
 * Chat rail reads, and their row menu with the Chat rail's actions (pin, move, read, fork, archive, delete with its
 * confirmation). Rename and Share… open the chat and hand the action to its header. Returns the Delete confirmation,
 * which the Studio root renders.
 */
export function useDesktopStudioChats({ computerId, api, runtimeSlot, authGeneration, projects, openChat, closeChatTabs, masterChatIds = NO_MASTERS }: StudioChatInputs) {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new runtime or sign-in is a new chat authority
  const client = useMemo(() => (api ? createCanonicalChatClient(api) : null), [api, runtimeSlot, authGeneration]);
  const navigation = useWorkNavigation(client, undefined, true);
  const store = navigation.store;
  const records = navigation.items;
  // As the Chat rail: a committed action updates or drops known items, never adds one.
  const setRecords = useCallback<Dispatch<SetStateAction<ChatNavigationRecord[]>>>((action) => {
    store?.update((current) => {
      const updated = typeof action === "function" ? action(current) : action;
      if (updated === current) return current;
      return updated.flatMap((record) => {
        const known = current.find((item) => item.chat.id === record.chat.id);
        return known ? [mergeChatNavigationRecord(known, record)] : [];
      });
    });
  }, [store]);
  const routeScopeRef = useRef({ client, key: computerId, generation: 0 });
  useLayoutEffect(() => {
    const scope = routeScopeRef.current;
    if (scope.client !== client || scope.key !== computerId) routeScopeRef.current = { client, key: computerId, generation: scope.generation + 1 };
  }, [client, computerId]);
  const moves = useWorkRailMoves({ client, projects, routeScopeRef, setRecords, setExpandedProjects: noExpand });
  useEffect(() => { if (moves.error) toast.error(moves.error); }, [moves.error]);
  const fork = useDesktopRowFork(api, (record) => openChat(record.chat.id, record.chat.title));
  useEffect(() => { if (fork.error) toast.error(fork.error); }, [fork.error]);
  // A confirmation belongs to this computer and chat connection: a switch drops it, and a late answer from the old
  // one never closes the new one's dialog or tabs.
  const deleteAuthority = useMemo(() => ({ client, computerId, api, runtimeSlot, authGeneration }), [client, computerId, api, runtimeSlot, authGeneration]);
  const remove = useCallback(async (target: { id: string; title: string }) => {
    if (!client) return false;
    await client.delete(target.id, canonicalChatRequestId());
    return true;
  }, [client]);
  const onDeleted = useCallback((target: { id: string }) => {
    // Only after the server confirms: drop the row and any tab still showing the chat.
    setRecords((current) => current.filter((item) => item.chat.id !== target.id));
    closeChatTabs(target.id);
  }, [setRecords, closeChatTabs]);
  const deletion = useChatDeleteConfirmation({ authority: deleteAuthority, remove: client ? remove : undefined, onDeleted });
  const openDelete = deletion.open;
  const pending = useRef<Record<string, true>>({});

  const host = useMemo(() => {
    const once = (key: string, work: () => Promise<void>) => {
      if (pending.current[key]) return;
      pending.current[key] = true;
      void work().finally(() => { delete pending.current[key]; });
    };
    const pin = (record: ChatNavigationRecord) => once(`pin:${record.chat.id}`, async () => {
      if (!client) return;
      try {
        const updated = await client.updateUserState(record.chat.id, { pinned: !record.chat.userState?.pinned });
        setRecords((current) => current.map((item) => (item.chat.id === updated.chat.id ? mergeChatNavigationRecord(item, updated) : item)));
      } catch (error: unknown) {
        console.warn("[studio] Chat pin update failed:", error instanceof Error ? error.name : "UnknownError");
        toast.error("Chat pin could not be updated.");
      }
    });
    const toggleRead = (record: ChatNavigationRecord) => once(`read:${record.chat.id}`, async () => {
      if (!client) return;
      try {
        const updated = await client.updateReadState(record.chat.id, chatReadAction(record));
        setRecords((current) => current.map((item) => mergeChatReadState(item, updated)));
      } catch (error: unknown) {
        console.warn("[studio] Chat read state update failed:", error instanceof Error ? error.name : "UnknownError");
        toast.error("The Chat could not be updated. Try again.");
      }
    });
    const archive = (record: ChatNavigationRecord) => once(`archive:${record.chat.id}`, async () => {
      if (!client || record.activeRun) return;
      try {
        await client.updateLifecycle(record.chat.id, { baseRevision: record.chat.revision, lifecycle: "archived" });
        setRecords((current) => current.filter((item) => item.chat.id !== record.chat.id));
      } catch (error: unknown) {
        console.warn("[studio] Chat archive failed:", error instanceof Error ? error.name : "UnknownError");
        toast.error("The Chat could not be archived. Try again.");
      }
    });
    const handoff = (record: ChatNavigationRecord, kind: "rename" | "share") => () => {
      openChat(record.chat.id, record.chat.title);
      requestChatAction(record.chat.id, kind);
    };
    return {
      computerId,
      handlers(chatId: string): ChatMenuHandlers | null {
        if (masterChatIds.has(chatId)) return null;
        const record = records.find((candidate) => candidate.chat.id === chatId);
        if (!client || !record) return null;
        return {
          pinned: record.chat.userState?.pinned === true,
          busy: Boolean(record.activeRun),
          onRename: handoff(record, "rename"),
          onPin: () => pin(record),
          moveItems: moves.moveItems(record),
          readLabel: isChatUnread(record) ? "Mark as read" : "Mark as unread",
          onToggleRead: () => toggleRead(record),
          ...(fork.fork ? { onFork: () => fork.fork?.(record) } : {}),
          onShare: handoff(record, "share"),
          onArchive: () => archive(record),
          onDelete: () => openDelete?.({ id: record.chat.id, title: record.chat.title }),
        };
      },
    };
  }, [client, computerId, records, moves, fork, setRecords, openChat, openDelete, masterChatIds]);
  // Bound while rendering, before the sidebar builds its menus: an imperative handoff, not a cached value (the React
  // Compiler may drop an unused useMemo). The effect rebinds after StrictMode's replay and releases only this host.
  setStudioChatRowHost(host);
  useEffect(() => setStudioChatRowHost(host), [host]);

  const chats = useMemo(() => {
    const now = Date.now();
    // Agent (bot) chats live under Agents, not Chats (as the Chat rail); master chats are tabs.
    return records.filter((record) => record.chat.lifecycle !== "archived" && record.classification.kind !== "bot" && !masterChatIds.has(record.chat.id))
      .slice(0, STUDIO_CHAT_LIMIT).map((record) => sidebarChat(record, computerId, now));
  }, [records, computerId, masterChatIds]);
  const dialog = (
    <DeleteConversationDialog conversation={deletion.dialog.target}
      deleting={deletion.dialog.deleting} error={deletion.dialog.error}
      onCancel={deletion.dialog.onCancel} onConfirm={deletion.dialog.onConfirm} />
  );
  return { chats, dialog };
}

// Registered when Electron Studio loads this module, so the first right-click already has its items.
registerStudioChatRowMenu();
