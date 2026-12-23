import { z } from "zod/v4";
import type { ChatOwner } from "./records.js";

type ListQueuedChats = (owner: ChatOwner, limit: number, afterChatId?: string) => Promise<string[]>;
const PAGE_SIZE = 20;
const MAX_OWNERS = 64;

/**
 * Name a fault in this Chat's own stored rows: a constraint rejected the change (SQLSTATE class 23)
 * or a queued message no longer parses. Every retry repeats it, so it must not fail the owner's
 * other Chats. Anything else, such as a lost connection, is undefined and still fails the read.
 */
function storedQueueFault(error: unknown): string | undefined {
  if (error instanceof z.ZodError) return "ZodError";
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return typeof code === "string" && /^23[0-9A-Z]{3}$/.test(code) ? code : undefined;
}

/** In-memory scan order only. Claims and authorization remain durable/current. */
export class QueuedChatRecovery {
  private readonly cursors = new Map<string, string>(); // bounded to64, LRU eviction below
  private closed = false;

  async recover(owner: ChatOwner, list: ListQueuedChats, dispatch: (chatId: string) => Promise<void>): Promise<void> {
    if (this.closed) return;
    const key = `${owner.type}:${owner.ownerId}`;
    const cursor = this.cursors.get(key);
    let ids = await list(owner, PAGE_SIZE, cursor);
    if (ids.length === 0 && cursor !== undefined && !this.closed) ids = await list(owner, PAGE_SIZE);
    for (const chatId of ids.slice(0, PAGE_SIZE)) {
      if (this.closed) return;
      try {
        await dispatch(chatId);
      } catch (error: unknown) {
        const fault = storedQueueFault(error);
        if (!fault) throw error;
        console.error("[chat/queue-recovery] Queued Chat recovery failed:", { chatId, fault });
      }
      if (this.closed) return;
      // Advance even when dispatch skips an unsupported Chat or one whose stored queue is faulty.
      this.cursors.delete(key);
      if (this.cursors.size >= MAX_OWNERS) {
        const oldest = this.cursors.keys().next().value;
        if (oldest !== undefined) this.cursors.delete(oldest);
      }
      this.cursors.set(key, chatId);
    }
    if (ids.length < PAGE_SIZE) this.cursors.delete(key);
  }

  close(): void {
    this.closed = true;
    this.cursors.clear();
  }
}
