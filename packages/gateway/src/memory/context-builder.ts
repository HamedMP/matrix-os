import { sql, type Kysely } from "kysely";
import type { ChatRunContext } from "@matrix-os/contracts";
import type { ChatOutboxEvent, ChatOwner } from "../chat/records.js";
import { ws5GateEnabled } from "../chat/ws5-gates.js";
import { chatSharedThroughScope } from "./chat-sharing.js";
import { MemoryRepository, type MemoryOwner } from "./repository.js";

export const MEMORY_CONTEXT_MAX_ITEMS = 24;
/** About 2K tokens of memory text per run (spec 2783 "Resource management"). */
export const MEMORY_CONTEXT_MAX_CHARS = 8_000;
const USAGES_PER_MEMORY = 50;
/** Memories offered to a turn that is not yet accepted; recorded only if the turn is admitted. */
const PENDING_USAGE_MAX = 256;
const PENDING_USAGE_TTL_MS = 2 * 60_000;

export type ChatMemoryContext = NonNullable<ChatRunContext["memory"]>;

export interface ChatMemoryContextSource {
  /**
   * Memories for a run of this chat, with the chat's project and sharing read now. Sharing is effective sharing:
   * the chat's own binding or its published project.
   */
  forRun(owner: MemoryOwner, chatId: string): Promise<ChatMemoryContext | undefined>;
  forChat(owner: MemoryOwner, chat: { chatId: string; projectId?: string; shared: boolean }): Promise<ChatMemoryContext | undefined>;
}

/**
 * Memories for one chat run (C3): pinned first, then most recently changed; private memories never reach shared
 * chats; project memories only reach that project. Usage is recorded once the turn is accepted, never blocking it.
 */
export function createChatMemoryContextSource(db: Kysely<unknown>, env: Readonly<Record<string, string | undefined>> = process.env,
  outbox?: { addOutboxObserver(observer: (input: { owner: ChatOwner; event: ChatOutboxEvent }) => void): { dispose(): void } }): ChatMemoryContextSource {
  const memory = new MemoryRepository(db);
  // Usage counts only for a turn the server accepted: a turn rejected after preparation never used these memories.
  const pending = new Map<string, { ids: string[]; at: number }>();
  outbox?.addOutboxObserver(({ event }) => {
    if (event.eventType !== "turn.accepted") return;
    const entry = pending.get(event.chatId);
    if (!entry) return;
    pending.delete(event.chatId);
    if (Date.now() - entry.at > PENDING_USAGE_TTL_MS) return;
    void recordUsage(db, entry.ids, event.chatId).catch((error: unknown) => {
      console.warn("[memory] Usage record failed:", error instanceof Error ? error.name : "UnknownError");
    });
  });
  return {
    async forRun(owner, chatId) {
      if (!ws5GateEnabled("studio_v2_chat", env)) return undefined;
      const row = await sql<{ collaboration: unknown; project_id: string | null }>`SELECT collaboration, project_id FROM chats
        WHERE id = ${chatId} AND owner_type = ${owner.type} AND owner_id = ${owner.ownerId}`.execute(db);
      const chat = row.rows[0];
      if (!chat) return undefined;
      const shared = chat.collaboration !== null || await chatSharedThroughScope(db, owner, chatId);
      return this.forChat(owner, { chatId, ...(chat.project_id ? { projectId: chat.project_id } : {}), shared });
    },
    async forChat(owner, chat) {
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
      pending.delete(chat.chatId);
      if (pending.size >= PENDING_USAGE_MAX) pending.delete(pending.keys().next().value!);
      pending.set(chat.chatId, { ids: eligible.slice(0, items.length).map((item) => item.id), at: Date.now() });
      return { items, truncated: items.length < eligible.length || eligible.length === 100 };
    },
  };
}

async function recordUsage(db: Kysely<unknown>, memoryIds: readonly string[], chatId: string): Promise<void> {
  if (!memoryIds.length) return;
  await db.transaction().execute(async (tx) => {
    for (const id of memoryIds) {
      await sql`INSERT INTO memory_usages (memory_id, consumer_kind, consumer_id, last_used_at) VALUES (${id}, 'chat', ${chatId}, now())
        ON CONFLICT (memory_id, consumer_kind, consumer_id) DO UPDATE SET last_used_at = now()`.execute(tx);
      await sql`DELETE FROM memory_usages WHERE memory_id = ${id} AND (consumer_kind, consumer_id) NOT IN (
        SELECT consumer_kind, consumer_id FROM memory_usages WHERE memory_id = ${id} ORDER BY last_used_at DESC LIMIT ${USAGES_PER_MEMORY})`.execute(tx);
    }
    await sql`UPDATE memory_items SET use_count = use_count + 1, last_used_at = now() WHERE id IN (${sql.join(memoryIds)})`.execute(tx);
  });
}
