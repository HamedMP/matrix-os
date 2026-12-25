import type { CanonicalChatRecord } from "@matrix-os/contracts";
import { useRouter, useSegments } from "expo-router";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo } from "react-native";

import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useCanonicalChatSession } from "@/lib/canonical-chat-session-context";
import { chatChangeFailureMessage, type ChatChange } from "@/lib/chat-changes";
import { useActiveGateway } from "@/lib/queries/use-active-gateway";
import { useChatChanges, usePendingChatChanges, type ChatChangeResult } from "@/lib/queries/use-chat-changes";
import { canonicalChatRequestId, isChatUnread } from "@/lib/requests/canonical-chat";
import { chatReadAction } from "@/lib/shared-chat-state";
import { CHAT_SCREEN_HREF, isProjectChatScreen } from "@/lib/shell-routes";
import { useScopedToast } from "@/lib/use-scoped-toast";

import { ManageChatsContext, chatManageMenu, type ManageChoice, type ManageMenuFor, type ManageMenuPlace } from "./manage-menu";

/** What `CanonicalUpdateChatTitleRequestSchema` takes. */
const CHAT_TITLE_MAX = 160;
const UNDO_MS = 6_000;
// Someone who listens to the screen has to find the button first.
const UNDO_SCREEN_READER_MS = 30_000;

const chatTitle = ({ chat }: CanonicalChatRecord) => chat.title.trim() || "New chat";

type ChatDialog =
  | { type: "rename"; record: CanonicalChatRecord; title: string; error: string | null }
  | { type: "delete"; record: CanonicalChatRecord; requestId: string; error: string | null };

/**
 * The actions of the person's own chats, for every list and for the open chat:
 * what each one does, the dialogs that ask for a name or before deleting, and
 * what the person is told. One of these sits around the signed-in shell.
 * All of it is for the account and computer the chats are on, and goes with them.
 */
export function ManageChatsProvider({ children }: { children: ReactNode }) {
  const { userId, computerKey } = useActiveGateway();
  const chatChanges = useChatChanges();
  const scope = `${userId} ${computerKey}`;
  const { isCurrent, showToast } = useScopedToast(scope);
  const pending = usePendingChatChanges(userId, computerKey);
  const { activeChatId, selectChat, leaveChat } = useCanonicalChatSession();
  const router = useRouter();
  const segments = useSegments();
  const [dialog, setDialog] = useState<ChatDialog | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [dialogScope, setDialogScope] = useState(scope);
  if (dialogScope !== scope) {
    setDialogScope(scope);
    setDialog(null);
  }

  // What is on screen when an answer arrives, not when the change was sent.
  const shown = useRef({ activeChatId, inProject: false });
  useEffect(() => {
    shown.current = { activeChatId, inProject: isProjectChatScreen(segments) };
  }, [activeChatId, segments]);

  /** Makes the change. Null when there is nothing to say about it, or nobody left to say it to. */
  const changeChat = async (change: ChatChange): Promise<ChatChangeResult | null> => {
    const result = await chatChanges.changeChat(change);
    return isCurrent() ? result : null;
  };

  /** Leaves the chat if it is open. Says whether the chat screen shows a new chat in its place. */
  const leave = (chatId: string): boolean => {
    if (shown.current.activeChatId !== chatId) return false;
    leaveChat(chatId);
    if (!shown.current.inProject) return true;
    // The project is beneath a chat opened from it, unless a link opened the chat.
    if (router.canGoBack()) router.back();
    else router.replace(CHAT_SCREEN_HREF as never);
    return false;
  };

  const restore = async (record: CanonicalChatRecord, reopen: boolean) => {
    const result = await changeChat({ type: "restore", record });
    if (!result) return;
    if (!result.ok) {
      showToast(chatChangeFailureMessage("restore", result.error.reason), "error");
      return;
    }
    if (reopen && shown.current.activeChatId === null) selectChat(record.chat.id);
    showToast(`Restored ${chatTitle(record)}`);
  };

  const archive = async (record: CanonicalChatRecord) => {
    const result = await changeChat({ type: "archive", record });
    if (!result) return;
    if (!result.ok) {
      showToast(chatChangeFailureMessage("archive", result.error.reason), "error");
      return;
    }
    const reopen = leave(record.chat.id);
    const archived = result.record ?? record;
    const listening = await AccessibilityInfo.isScreenReaderEnabled();
    showToast(`Archived ${chatTitle(record)}`, "success", {
      durationMs: listening ? UNDO_SCREEN_READER_MS : UNDO_MS,
      action: { label: "Undo", onPress: () => void restore(archived, reopen) },
    });
  };

  /** Pin and read marks. Lists show them; in the open chat nothing else would. */
  const mark = async (change: Extract<ChatChange, { type: "pin" | "read" }>, place: ManageMenuPlace, done: string) => {
    const result = await changeChat(change);
    if (!result) return;
    if (!result.ok) showToast(chatChangeFailureMessage(change.type, result.error.reason), "error");
    else if (place === "chat") showToast(done);
  };

  const choose = (record: CanonicalChatRecord, place: ManageMenuPlace, choice: ManageChoice) => {
    if (choice === "pin") {
      const pinned = record.chat.userState?.pinned !== true;
      void mark({ type: "pin", record, pinned }, place, pinned ? "Chat pinned" : "Chat unpinned");
    } else if (choice === "read") {
      void mark({ type: "read", record, request: chatReadAction(record) }, place, isChatUnread(record) ? "Marked as read" : "Marked as unread");
    } else if (choice === "archive") void archive(record);
    else if (choice === "restore") void restore(record, false);
    else if (choice === "rename") setDialog({ type: "rename", record, title: chatTitle(record), error: null });
    // One decision to delete, one request id: a second try after a lost answer is not a second deletion.
    else setDialog({ type: "delete", record, requestId: canonicalChatRequestId(), error: null });
  };

  // Menus are built as rows are drawn, so they read what to do when it is chosen.
  const latestChoose = useRef(choose);
  useEffect(() => { latestChoose.current = choose; });
  const menuFor = useMemo<ManageMenuFor>(() => {
    const changing = new Set(pending.map(({ record }) => record.chat.id));
    return (record, place = "list") => chatManageMenu(
      record,
      changing.has(record.chat.id),
      (choice) => latestChoose.current(record, place, choice),
    );
  }, [pending]);

  const submit = async (asked: ChatDialog, change: ChatChange): Promise<void> => {
    if (submitting) return;
    setSubmitting(true);
    let result: ChatChangeResult | null;
    try {
      result = await changeChat(change);
    } finally {
      setSubmitting(false);
    }
    if (!result) return;
    if (result.ok) {
      setDialog(null);
      if (asked.type === "rename") showToast("Chat renamed");
      else {
        leave(asked.record.chat.id);
        showToast("Chat deleted");
      }
      return;
    }
    const { reason, current } = result.error;
    if (reason === "not_found" || reason === "agent") {
      setDialog(null);
      if (reason === "not_found") leave(asked.record.chat.id);
      showToast(chatChangeFailureMessage(asked.type, reason), "error");
    } else if (reason === "conflict" && current && asked.type === "rename") {
      setDialog({ ...asked, record: current, error: `This chat is now called “${chatTitle(current)}”. Save again to use your name.` });
    } else if (reason === "conflict" && current && current.chat.lifecycle !== asked.record.chat.lifecycle) {
      setDialog(null);
      showToast("This chat was restored on another device, so it was not deleted.", "error");
    } else if (reason === "conflict" && current) {
      setDialog({ ...asked, record: current, error: "This chat changed on another device. Delete it anyway?" });
    } else {
      setDialog({ ...asked, error: chatChangeFailureMessage(asked.type, reason) });
    }
  };

  const confirm = (asked: ChatDialog) => {
    if (asked.type === "delete") {
      void submit(asked, { type: "delete", record: asked.record, requestId: asked.requestId });
      return;
    }
    const title = asked.title.trim();
    if (!title) setDialog({ ...asked, error: "Enter a name." });
    else if (title === asked.record.chat.title) setDialog(null);
    else void submit(asked, { type: "rename", record: asked.record, title });
  };

  return (
    <ManageChatsContext value={menuFor}>
      {children}
      <ManageChatDialog
        // It keeps what it last asked about while it fades away: not for the next account.
        key={scope}
        dialog={dialog}
        busy={submitting}
        onChangeTitle={(title) => setDialog((current) => (current?.type === "rename" ? { ...current, title, error: null } : current))}
        onCancel={() => setDialog(null)}
        onConfirm={confirm}
      />
    </ManageChatsContext>
  );
}

function ManageChatDialog({ dialog, busy, onChangeTitle, onCancel, onConfirm }: {
  dialog: ChatDialog | null;
  busy: boolean;
  onChangeTitle: (title: string) => void;
  onCancel: () => void;
  onConfirm: (dialog: ChatDialog) => void;
}) {
  // What it last asked about, kept while it fades away.
  const [shown, setShown] = useState(dialog);
  if (dialog && dialog !== shown) setShown(dialog);
  const drawn = dialog ?? shown;
  const renaming = drawn?.type === "rename";

  return (
    <ConfirmDialog
      visible={dialog !== null}
      title={renaming ? "Rename chat" : "Delete this chat forever?"}
      message={renaming
        ? `Use a name of up to ${CHAT_TITLE_MAX} characters.`
        : `This permanently deletes “${drawn ? chatTitle(drawn.record) : ""}” and its messages. This can’t be undone.`}
      confirmLabel={renaming ? "Save" : "Delete forever"}
      dismissAccessibilityLabel="Close dialog"
      destructive={!renaming}
      busy={busy}
      error={drawn?.error}
      field={renaming ? {
        accessibilityLabel: "Chat name",
        value: drawn.title,
        onChangeText: onChangeTitle,
        maxLength: CHAT_TITLE_MAX,
        prose: true,
      } : undefined}
      onCancel={onCancel}
      onConfirm={() => { if (dialog && !busy) onConfirm(dialog); }}
    />
  );
}
