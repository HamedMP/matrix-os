import type { CanonicalChatRecord, CanonicalUpdateChatReadStateRequest } from "@matrix-os/contracts";

import { chatActivityAt } from "@/lib/requests/canonical-chat";
import type { ChatChangeFailure } from "@/lib/requests/chat-management";
import { mergeChatReadState } from "@/lib/shared-chat-state";

/** One change a person makes to a chat. `record` is the chat as they saw it. */
export type ChatChange = { record: CanonicalChatRecord } & (
  | { type: "pin"; pinned: boolean }
  | { type: "read"; request: CanonicalUpdateChatReadStateRequest }
  | { type: "rename"; title: string }
  | { type: "archive" }
  | { type: "restore" }
  /** `requestId` names the decision to delete, so a repeat after a lost answer is not a second one. */
  | { type: "delete"; requestId: string }
);

export type ChatChangeType = ChatChange["type"];

/** What a list shows, and so what a change does to it. */
export interface ChatListPlace {
  /** The archived chats, rather than the active ones. */
  archived: boolean;
  /** The list holds only this project's chats. */
  projectId?: string;
  /**
   * Where a restored chat may go: `anywhere` in a list that is loaded to its
   * end, `between` loaded chats while older ones are missing, or `never` in one
   * that is not sorted by activity.
   */
  insert: "anywhere" | "between" | "never";
}

function activated(record: CanonicalChatRecord): CanonicalChatRecord {
  return { ...record, chat: { ...record.chat, lifecycle: "active", archivedAt: undefined } };
}

/** `record` with what the server answered. Its place in the list, and anything newer, stays. */
export function answeredChat(record: CanonicalChatRecord, answer: CanonicalChatRecord): CanonicalChatRecord {
  const { title, lifecycle, archivedAt, revision, userState } = answer.chat;
  const chat = answer.chat.revision < record.chat.revision
    ? { ...record.chat, userState }
    : { ...record.chat, title, lifecycle, archivedAt, revision, userState };
  return mergeChatReadState({ ...record, chat }, answer);
}

/** `record` as it will be if the server takes the change. */
function expected(record: CanonicalChatRecord, change: ChatChange): CanonicalChatRecord {
  if (change.type === "pin") {
    const { userState = { readThroughSeq: 0, muted: false } } = record.chat;
    return { ...record, chat: { ...record.chat, userState: { ...userState, pinned: change.pinned } } };
  }
  if (change.type === "read" && record.readState) {
    const unread = change.request.type === "mark_unread";
    return { ...record, readState: { ...record.readState, unread, markedUnread: unread } };
  }
  // A new name is shown once the server has taken it: until then its dialog is open over the list.
  return record;
}

function insertByActivity(chats: readonly CanonicalChatRecord[], record: CanonicalChatRecord, insert: ChatListPlace["insert"]) {
  const activity = Date.parse(chatActivityAt(record));
  const after = chats.findIndex((chat) => Date.parse(chatActivityAt(chat)) < activity);
  if (after === -1) return insert === "anywhere" ? [...chats, record] : chats;
  return [...chats.slice(0, after), record, ...chats.slice(after)];
}

/**
 * `chats` with the change made: as it is expected to be while the request runs,
 * and as `answer` says once the server has answered. The same array comes back
 * when nothing in it changes.
 */
export function applyChatChange(
  chats: readonly CanonicalChatRecord[],
  change: ChatChange,
  place: ChatListPlace,
  answer?: CanonicalChatRecord,
): readonly CanonicalChatRecord[] {
  const { id } = change.record.chat;
  const index = chats.findIndex(({ chat }) => chat.id === id);
  if (index === -1) {
    const belongs = change.type === "restore" && !place.archived && place.insert !== "never"
      && (place.projectId === undefined || place.projectId === change.record.projectId);
    return belongs ? insertByActivity(chats, activated(answer ? answeredChat(change.record, answer) : change.record), place.insert) : chats;
  }
  const leaves = change.type === "delete" || change.type === (place.archived ? "restore" : "archive");
  if (leaves) return chats.filter(({ chat }) => chat.id !== id);
  const current = chats[index]!;
  const next = answer ? answeredChat(current, answer) : expected(current, change);
  return next === current ? chats : chats.map((record) => (record === current ? next : record));
}

/** `chats` with every change drawn in that is still on its way to the server. */
export function withPendingChanges(
  chats: readonly CanonicalChatRecord[],
  pending: readonly ChatChange[],
  place: ChatListPlace,
): readonly CanonicalChatRecord[] {
  return pending.reduce((shown, change) => applyChatChange(shown, change, place), chats);
}

const NOT_DONE: Record<ChatChangeType, string> = {
  pin: "Chat pin could not be updated. Try again.",
  read: "The chat could not be updated. Try again.",
  rename: "The chat could not be renamed. Try again.",
  archive: "The chat could not be archived. Try again.",
  restore: "The chat could not be restored. Try again.",
  delete: "The chat could not be deleted. Try again.",
};

/** What the person is told when a change was not made. */
export function chatChangeFailureMessage(type: ChatChangeType, reason: ChatChangeFailure): string {
  if (reason === "not_found") return "This chat no longer exists.";
  if (reason === "offline") return "Your computer did not answer. Check your connection and try again.";
  if (type === "archive" || type === "delete") {
    if (reason === "busy") return `This chat is working. Stop it first, then ${type} it.`;
    if (reason === "agent") return `This chat belongs to an agent, so it can’t be ${type}d.`;
  }
  return NOT_DONE[type];
}
