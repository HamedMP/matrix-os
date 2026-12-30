import type { CanonicalChatRecord } from "@matrix-os/contracts";

import type { ChatChange } from "@/lib/chat-changes";
import {
  ChatChangeError,
  deleteArchivedChat,
  deleteChat,
  fetchChatAgent,
  fetchChatRecord,
  setChatLifecycle,
  setChatPinned,
  setChatRead,
  setChatTitle,
} from "@/lib/requests/chat-management";
import type { RequestToken } from "@/lib/requests/http";

function hasReason(error: unknown, reason: ChatChangeError["reason"]): boolean {
  return error instanceof ChatChangeError && error.reason === reason;
}

/**
 * An agent keeps one chat: deleted, the agent never gets another, and archived,
 * the agent cannot be opened. The lists leave these chats out only once the
 * agents have been read, so the computer is asked whose chat it is.
 */
async function refuseAgentChat(token: RequestToken, gatewayUrl: string, chatId: string): Promise<void> {
  let agentId: string | null;
  try {
    agentId = await fetchChatAgent(token, gatewayUrl, chatId);
  } catch (error: unknown) {
    // A computer from before agents cannot be asked, and has none.
    if (hasReason(error, "not_found")) return;
    throw error;
  }
  if (agentId) throw new ChatChangeError("agent");
}

/**
 * Makes one change on the computer and resolves the chat it answers with, or
 * nothing for a deleted chat. Rejects with a `ChatChangeError`; its `current`
 * is the chat as it is now when the person has to decide again.
 *
 * Another device may have changed the chat since this phone read it. A change
 * that still means the same is then made once more on the chat as it is now.
 */
export async function makeChatChange(
  token: RequestToken,
  gatewayUrl: string,
  change: ChatChange,
): Promise<CanonicalChatRecord | undefined> {
  const { chat } = change.record;
  const read = () => fetchChatRecord(token, gatewayUrl, chat.id);

  if (change.type === "archive" || change.type === "delete") await refuseAgentChat(token, gatewayUrl, chat.id);

  if (change.type === "pin") return setChatPinned(token, gatewayUrl, chat.id, change.pinned);

  if (change.type === "read") {
    const { request } = change;
    const answer = await setChatRead(token, gatewayUrl, chat.id, request);
    // The server lets a mark at an old version pass without a word. Only as far
    // as the person saw is marked again, so a reply that came since stays unread.
    const passed = request.type === "mark_read" && answer.readState?.unread
      && (answer.readState.markedUnread || answer.readState.readThroughSeq < request.throughSeq);
    return passed
      ? setChatRead(token, gatewayUrl, chat.id, { ...request, baseVersion: answer.readState!.version })
      : answer;
  }

  if (change.type === "rename") {
    // The lists do not know a title's version, and the name may have changed
    // while the person typed. A name nobody here has seen is not replaced.
    const seen = async () => {
      const current = await read();
      if (current.chat.title !== chat.title) throw new ChatChangeError("conflict", current);
      return current.chat.titleVersion;
    };
    const expectedTitleVersion = await seen();
    if (expectedTitleVersion === undefined) throw new ChatChangeError("unavailable");
    try {
      return await setChatTitle(token, gatewayUrl, chat.id, { title: change.title, expectedTitleVersion });
    } catch (error: unknown) {
      if (hasReason(error, "conflict")) await seen();
      throw error;
    }
  }

  if (change.type === "delete") {
    const { requestId: clientRequestId } = change;
    try {
      return await (chat.lifecycle === "archived"
        ? deleteArchivedChat(token, gatewayUrl, chat.id, { clientRequestId, baseRevision: chat.revision })
        : deleteChat(token, gatewayUrl, chat.id, clientRequestId));
    } catch (error: unknown) {
      if (hasReason(error, "not_found")) return undefined;
      if (hasReason(error, "conflict")) throw new ChatChangeError("conflict", await read());
      throw error;
    }
  }

  const lifecycle = change.type === "archive" ? "archived" : "active";
  try {
    return await setChatLifecycle(token, gatewayUrl, chat.id, { lifecycle, baseRevision: chat.revision });
  } catch (error: unknown) {
    if (!hasReason(error, "conflict")) throw error;
    const current = await read();
    if (current.chat.lifecycle === lifecycle) return current;
    return setChatLifecycle(token, gatewayUrl, chat.id, { lifecycle, baseRevision: current.chat.revision });
  }
}
