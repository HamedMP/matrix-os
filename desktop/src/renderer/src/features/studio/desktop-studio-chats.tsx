import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { toast } from "sonner";
import {
  chatReadAction, isChatUnread, mergeChatNavigationRecord, mergeChatReadState, registerStudioChatRowMenu, requestChatAction, setStudioChatRowHost,
  type ChatMenuHandlers, type ChatNavigationRecord,
} from "@matrix-os/ui";
import type { TreeChat } from "@matrix-os/ui/studio";
import { createCanonicalChatClient } from "../../lib/canonical-chat-client";
import { useBoard } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { canonicalChatRequestId } from "../chat/canonical-chat-submission";
import { DeleteConversationDialog } from "../chat/DeleteConversationDialog";
import { useDesktopRowFork } from "../chat/use-desktop-row-fork";
import { useWorkNavigation } from "../work/use-work-navigation";
import { useWorkRailMoves } from "../work/work-rail/use-work-rail-moves";
import { activateStudioTab, closeStudioTab } from "./studio-actions";

/** The sidebar shows at most this many chats per section (as Web Studio). */
const STUDIO_CHAT_LIMIT = 50;
const noExpand: Dispatch<SetStateAction<Record<string, boolean>>> = () => undefined;

/** Opens a chat in the Chat tab and makes it the active Studio tab (as the Chat rail's row click). */
export function openStudioChat(chatId: string, title?: string): void {
  useTabs.getState().openTab({ kind: "work", title: "Chat", workRoute: "chat", chatId, chatTitle: title, chatView: "conversation", closable: false });
  const id = useTabs.getState().activeTabId;
  if (id) activateStudioTab(id);
}

const treeChat = (record: ChatNavigationRecord, computerId: string): TreeChat => ({
  id: record.chat.id, title: record.chat.title || "New chat", status: record.activeRun ? "working" : "idle", ref: { kind: "chat", computerId, chatId: record.chat.id },
});

/**
 * Figma 3b.2 + L10.1 on Electron Studio: this computer's chats for the sidebar's Pinned and Chats, from the same
 * navigation store the Chat rail reads, and their row menu with the Chat rail's actions (pin, move, read, fork,
 * archive, delete with its confirmation). Rename and Share… open the chat and hand the action to its header.
 */
export function useDesktopStudioChats(computerId: string) {
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new runtime or sign-in is a new chat authority
  const client = useMemo(() => (api ? createCanonicalChatClient(api) : null), [api, runtimeSlot, authGeneration]);
  const navigation = useWorkNavigation(client, undefined, true);
  const store = navigation.store;
  const records = navigation.items;
  const projects = useBoard((state) => state.projects);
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
  const fork = useDesktopRowFork(api, (record) => openStudioChat(record.chat.id, record.chat.title));
  useEffect(() => { if (fork.error) toast.error(fork.error); }, [fork.error]);
  const [deleteTarget, setDeleteTarget] = useState<ChatNavigationRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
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
      openStudioChat(record.chat.id, record.chat.title);
      requestChatAction(record.chat.id, kind);
    };
    return {
      computerId,
      handlers(chatId: string): ChatMenuHandlers | null {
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
          onDelete: () => { setDeleteError(null); setDeleteTarget(record); },
        };
      },
    };
  }, [client, computerId, records, moves, fork, setRecords]);
  // Handed over before the sidebar renders: its row menus are built while it renders.
  useMemo(() => setStudioChatRowHost(host), [host]);
  useEffect(() => () => { setStudioChatRowHost(null); }, []);

  const confirmDelete = () => {
    const target = deleteTarget;
    if (!client || !target || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    void client.delete(target.chat.id, canonicalChatRequestId()).then(() => {
      // Only after the server confirms: drop the row and any tab still showing the chat.
      setRecords((current) => current.filter((item) => item.chat.id !== target.chat.id));
      for (const tab of useTabs.getState().tabs) if (tab.chatId === target.chat.id) closeStudioTab(tab.id);
      setDeleteTarget(null);
    }).catch((error: unknown) => {
      console.warn("[studio] Chat deletion failed:", error instanceof Error ? error.name : "UnknownError");
      setDeleteError("The Chat could not be deleted. Try again.");
    }).finally(() => setDeleting(false));
  };

  const { pinned, chats } = useMemo(() => {
    // Agent (bot) chats live under Agents, not Chats (as the Chat rail).
    const visible = records.filter((record) => record.chat.lifecycle !== "archived" && record.classification.kind !== "bot");
    const rows = (isPinned: boolean) => visible.filter((record) => (record.chat.userState?.pinned === true) === isPinned)
      .slice(0, STUDIO_CHAT_LIMIT).map((record) => treeChat(record, computerId));
    return { pinned: rows(true), chats: rows(false) };
  }, [records, computerId]);
  const dialog = (
    <DeleteConversationDialog conversation={deleteTarget ? { id: deleteTarget.chat.id, title: deleteTarget.chat.title } : null}
      deleting={deleting} error={deleteError} onCancel={() => { if (!deleting) setDeleteTarget(null); }} onConfirm={confirmDelete} />
  );
  return { pinned, chats, dialog };
}

// Registered when Electron Studio loads this module, so the first right-click already has its items.
registerStudioChatRowMenu();
