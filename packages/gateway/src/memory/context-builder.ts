import type { Kysely, Transaction } from "kysely";
import type { ChatRunContext, MemoryItem } from "@matrix-os/contracts";
import { ws5GateEnabled } from "../chat/ws5-gates.js";
import { readMemoryForChatRun } from "./chat-sharing.js";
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
   * Sharing is effective sharing: the chat's own binding or its published project. Private memories go only to a
   * live run of an unshared chat, and the run is marked as holding them in the same transaction, under the chat lock
   * publication takes. The result is for one provider call and must not be stored on the run: a queued or retried
   * run asks again, so a memory forgotten, edited or moved out of scope since is never sent. Call `recordUsage` after
   * the final dispatch context accepts the memory.
   */
  forRun(owner: MemoryOwner, run: { chatId: string; runId: string }): Promise<ChatMemoryForRun | undefined>;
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
  /** Scope is filtered in SQL before the limit, so other projects' memories never crowd out eligible ones. */
  const eligible = (owner: MemoryOwner, chat: { excludePrivate: boolean; projectId?: string | null }, executor?: Transaction<unknown>) =>
    memory.listForConsumer(owner, { excludePrivate: chat.excludePrivate, ...(chat.projectId ? { projectId: chat.projectId } : {}) }, 100, executor);
  /** Pinned first, then the item and text caps: exactly what one provider call is sent. */
  const fit = (candidates: readonly MemoryItem[]) => {
    const kept: MemoryItem[] = [];
    let chars = 0;
    for (const item of candidates) {
      if (kept.length >= MEMORY_CONTEXT_MAX_ITEMS || chars + item.content.length > MEMORY_CONTEXT_MAX_CHARS) break;
      kept.push(item);
      chars += item.content.length;
    }
    return { kept, truncated: kept.length < candidates.length || candidates.length === 100 };
  };
  const context = (kept: readonly MemoryItem[], truncated: boolean): ChatMemoryContext | undefined => kept.length === 0 ? undefined
    : { items: kept.map((item) => ({ content: item.content, kind: item.kind, pinned: item.pinned })), truncated };
  return {
    async forRun(owner, run) {
      if (!ws5GateEnabled("studio_v2_chat", env)) return undefined;
      // Read under the chat lock publication takes; the run is marked if it is sent a private memory (WS-5 fence).
      let truncated = false;
      const read = await readMemoryForChatRun(db, owner, { chatId: run.chatId, runId: run.runId }, async (tx, chat) => {
        const sent = fit(await eligible(owner, chat, tx));
        truncated = sent.truncated;
        return sent.kept;
      });
      const selected = read ? context(read.items, truncated) : undefined;
      if (!read || !selected) return undefined;
      const ids = read.items.map((item) => item.id);
      return { memory: selected, recordUsage: () => usage.enqueue(ids, read.chatId) };
    },
    async forChat(owner, chat) {
      if (!ws5GateEnabled("studio_v2_chat", env)) return undefined;
      const sent = fit(await eligible(owner, { excludePrivate: chat.shared, ...(chat.projectId ? { projectId: chat.projectId } : {}) }));
      return context(sent.kept, sent.truncated);
    },
    recordUsage: usage.enqueue,
    close: usage.close,
  };
}
