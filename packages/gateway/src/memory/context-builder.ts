import { sql, type Kysely } from "kysely";
import type { ChatRunContext } from "@matrix-os/contracts";
import { ws5GateEnabled } from "../chat/ws5-gates.js";
import { chatSharedThroughScope } from "./chat-sharing.js";
import { MemoryRepository, type MemoryOwner } from "./repository.js";
import { createMemoryUsageRecorder } from "./usage-recorder.js";

export const MEMORY_CONTEXT_MAX_ITEMS = 24;
/** About 2K tokens of memory text per run (spec 2783 "Resource management"). */
export const MEMORY_CONTEXT_MAX_CHARS = 8_000;

export type ChatMemoryContext = NonNullable<ChatRunContext["memory"]>;
export type ChatMemoryForRun = { memory: ChatMemoryContext; recordUsage(): void };
type ChatScope = { chatId: string; projectId?: string; shared: boolean };

export interface ChatMemoryContextSource {
  /**
   * Memories for a run of this chat that is being dispatched now, with the chat's project and sharing read now.
   * Sharing is effective sharing: the chat's own binding or its published project. The result is for one provider
   * call and must not be stored on the run: a queued or retried run asks again, so a memory forgotten, edited or
   * moved out of scope since is never sent. Call `recordUsage` after the final dispatch context accepts the memory.
   */
  forRun(owner: MemoryOwner, chatId: string): Promise<ChatMemoryForRun | undefined>;
  /** The same selection for a stated scope, with no usage recorded. */
  forChat(owner: MemoryOwner, chat: ChatScope): Promise<ChatMemoryContext | undefined>;
  recordUsage(memoryIds: readonly string[], chatId: string): void;
  close(): Promise<void>;
}

/**
 * Memories for one chat run (C3): pinned first, then most recently changed; private memories never reach shared
 * chats; project memories only reach that project.
 */
export function createChatMemoryContextSource(db: Kysely<unknown>, env: Readonly<Record<string, string | undefined>> = process.env): ChatMemoryContextSource {
  const memory = new MemoryRepository(db);
  const usage = createMemoryUsageRecorder(db);
  const select = async (owner: MemoryOwner, chat: ChatScope) => {
    if (!ws5GateEnabled("studio_v2_chat", env)) return undefined;
    // Scope is filtered in SQL before the limit, so other projects' memories never crowd out eligible ones.
    const eligible = await memory.listForConsumer(owner, { excludePrivate: chat.shared, ...(chat.projectId ? { projectId: chat.projectId } : {}) }, 100);
    const items: ChatMemoryContext["items"] = [];
    let chars = 0;
    for (const item of eligible) {
      if (items.length >= MEMORY_CONTEXT_MAX_ITEMS || chars + item.content.length > MEMORY_CONTEXT_MAX_CHARS) break;
      items.push({ content: item.content, kind: item.kind, pinned: item.pinned });
      chars += item.content.length;
    }
    if (items.length === 0) return undefined;
    return { ids: eligible.slice(0, items.length).map((item) => item.id),
      context: { items, truncated: items.length < eligible.length || eligible.length === 100 } };
  };
  return {
    async forRun(owner, chatId) {
      if (!ws5GateEnabled("studio_v2_chat", env)) return undefined;
      const row = await sql<{ collaboration: unknown; project_id: string | null }>`SELECT collaboration, project_id FROM chats
        WHERE id = ${chatId} AND owner_type = ${owner.type} AND owner_id = ${owner.ownerId}`.execute(db);
      const chat = row.rows[0];
      if (!chat) return undefined;
      const shared = chat.collaboration !== null || await chatSharedThroughScope(db, owner, chatId);
      const selected = await select(owner, { chatId, ...(chat.project_id ? { projectId: chat.project_id } : {}), shared });
      if (!selected) return undefined;
      return {
        memory: selected.context,
        recordUsage: () => usage.enqueue(selected.ids, chatId),
      };
    },
    forChat: async (owner, chat) => (await select(owner, chat))?.context,
    recordUsage: usage.enqueue,
    close: usage.close,
  };
}
