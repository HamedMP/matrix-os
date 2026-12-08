import type { MemoryItem, MemoryRemember } from "@matrix-os/contracts";
import { MemoryRepository, type MemoryOwner } from "./repository.js";

/**
 * MemoryPort (spec 2783 "Interfaces produced"): the one way the kernel, WS-6 rabbits, WS-7 Brain, WS-14 voice and
 * WS-16 chat import read and write Matrix memory. Injected at registration time, never through globals.
 */
export interface MemoryPort {
  remember(owner: MemoryOwner, input: MemoryRemember): Promise<{ item: MemoryItem; created: boolean }>;
  /** Writes `suggested` items only (WS-16 81.11 "facts to keep or forget"). */
  suggest(owner: MemoryOwner, input: Omit<MemoryRemember, "state">): Promise<{ item: MemoryItem; created: boolean }>;
  recall(owner: MemoryOwner, query: string, limit?: number): Promise<MemoryItem[]>;
  /** Scope-filtered: private memories never reach shared chats or rabbits. */
  recallForConsumer(owner: MemoryOwner, consumer: { kind: "chat" | "rabbit" | "kernel"; shared: boolean; projectId?: string; query?: string }, limit?: number): Promise<MemoryItem[]>;
  forget(owner: MemoryOwner, id: string, options: { baseRevision: number; suppress: boolean; clientRequestId: string }): Promise<void>;
  list(owner: MemoryOwner, limit?: number): Promise<MemoryItem[]>;
}

export function createMemoryPort(repository: MemoryRepository): MemoryPort {
  const page = async (owner: MemoryOwner, q: string | undefined, limit: number) =>
    (await repository.list(owner, { tab: "all", limit: Math.min(100, Math.max(1, limit)), ...(q ? { q } : {}) })).items;
  return {
    remember: (owner, input) => repository.remember(owner, input),
    suggest: (owner, input) => repository.remember(owner, { ...input, state: "suggested" }),
    recall: (owner, query, limit = 10) => page(owner, query.slice(0, 200), limit),
    recallForConsumer: (owner, consumer, limit = 24) => repository.listForConsumer(owner, {
      excludePrivate: consumer.shared || consumer.kind === "rabbit",
      ...(consumer.projectId ? { projectId: consumer.projectId } : {}),
      ...(consumer.query?.trim() ? { q: consumer.query.trim().slice(0, 200) } : {}),
    }, Math.min(24, limit)),
    async forget(owner, id, options) { await repository.forget(owner, id, options); },
    list: (owner, limit = 100) => page(owner, undefined, limit),
  };
}
