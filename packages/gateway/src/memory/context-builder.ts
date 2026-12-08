import { sql, type Kysely } from "kysely";
import type { ChatRunContext } from "@matrix-os/contracts";
import { ws5GateEnabled } from "../chat/ws5-gates.js";
import { MemoryRepository, type MemoryOwner } from "./repository.js";

export const MEMORY_CONTEXT_MAX_ITEMS = 24;
/** About 2K tokens of memory text per run (spec 2783 "Resource management"). */
export const MEMORY_CONTEXT_MAX_CHARS = 8_000;
const USAGES_PER_MEMORY = 50;

export type ChatMemoryContext = NonNullable<ChatRunContext["memory"]>;

export interface ChatMemoryContextSource {
  forChat(owner: MemoryOwner, chat: { chatId: string; projectId?: string; shared: boolean }): Promise<ChatMemoryContext | undefined>;
}

/**
 * Memories for one chat run (C3): pinned first, then most recently changed; private memories never reach shared
 * chats; project memories only reach that project. Usage is recorded best-effort after the read, never blocking it.
 */
export function createChatMemoryContextSource(db: Kysely<unknown>, env: Readonly<Record<string, string | undefined>> = process.env): ChatMemoryContextSource {
  const memory = new MemoryRepository(db);
  return {
    async forChat(owner, chat) {
      if (!ws5GateEnabled("studio_v2_chat", env)) return undefined;
      const page = await memory.list(owner, { tab: "all", limit: 100 });
      const eligible = page.items.filter((item) => {
        if (item.scope === "private") return !chat.shared;
        if (item.scope === "project") return chat.projectId !== undefined && item.scopeRef === chat.projectId;
        return true;
      });
      const items: ChatMemoryContext["items"] = [];
      let chars = 0;
      for (const item of eligible) {
        if (items.length >= MEMORY_CONTEXT_MAX_ITEMS || chars + item.content.length > MEMORY_CONTEXT_MAX_CHARS) break;
        items.push({ content: item.content, kind: item.kind, pinned: item.pinned });
        chars += item.content.length;
      }
      if (items.length === 0) return undefined;
      const used = eligible.slice(0, items.length).map((item) => item.id);
      void recordUsage(db, used, chat.chatId).catch((error: unknown) => {
        console.warn("[memory] Usage record failed:", error instanceof Error ? error.name : "UnknownError");
      });
      return { items, truncated: items.length < eligible.length || page.nextCursor !== undefined };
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
