import { sql, type Kysely } from "kysely";
import { CanonicalChatMessageIdSchema } from "@matrix-os/contracts";
import type { ChatOwner } from "./records.js";
import { visibleChatMessagePredicate } from "./records.js";

/**
 * A3 reply target lookup: the stored text of a committed, visible user or assistant message in this owner's chat.
 * Messages from another chat, rewound messages and pending messages resolve to null.
 */
export function createReplyResolver(db: Kysely<unknown>) {
  return async (owner: ChatOwner, chatId: string, messageIdInput: string): Promise<{ role: "user" | "assistant"; text: string } | null> => {
    const messageId = CanonicalChatMessageIdSchema.parse(messageIdInput);
    const row = await sql<{ role: string; search_text: string }>`SELECT chat_messages.role, chat_messages.search_text FROM chat_messages
      JOIN chats ON chats.id = chat_messages.chat_id
      WHERE chat_messages.id = ${messageId} AND chat_messages.chat_id = ${chatId}
        AND chats.owner_type = ${owner.type} AND chats.owner_id = ${owner.ownerId}
        AND chat_messages.state = 'committed' AND chat_messages.role IN ('user', 'assistant')
        AND ${visibleChatMessagePredicate()}`.execute(db);
    const found = row.rows[0];
    return found ? { role: found.role as "user" | "assistant", text: found.search_text } : null;
  };
}
