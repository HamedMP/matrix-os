import { randomUUID } from "node:crypto";
import type { KernelMemoryPort } from "@matrix-os/kernel";
import type { ChatRepository } from "../chat/repository.js";
import { MemoryLearningService } from "./learning.js";
import { createMemoryPort } from "./port.js";
import { importLegacyKernelMemories, type LegacyKernelMemory } from "./legacy-kernel-import.js";
import { MemoryRepository } from "./repository.js";

/**
 * The kernel's memory tools on Postgres (C4), bound to the computer's owner. Without a chat database or an owner id
 * the kernel keeps its legacy store until C5 removes it.
 */
export function createKernelMemoryPort(chats: ChatRepository | null, ownerId: string | undefined): KernelMemoryPort | undefined {
  if (!chats || !ownerId || !/^[A-Za-z0-9_-]{1,256}$/.test(ownerId)) return undefined;
  const owner = { type: "personal" as const, ownerId };
  const repository = new MemoryRepository(chats.kysely as never);
  const learning = new MemoryLearningService(chats.kysely as never, repository);
  const port = createMemoryPort(repository);
  const view = (item: { id: string; content: string; kind: string; pinned: boolean }) => ({ id: item.id, content: item.content, kind: item.kind, pinned: item.pinned });
  return {
    async remember(content, kind) {
      const outcome = await learning.remember(owner, null, { content, kind });
      if (!outcome.stored) return { stored: false, text: outcome.text };
      return { stored: true, text: outcome.state === "active" ? "Remembered." : "Saved as a suggestion for the owner to keep or dismiss in Memory." };
    },
    recall: async (query, limit) => (await port.recall(owner, query, limit)).map(view),
    async forget(id) {
      try {
        const item = await repository.get(owner, id);
        await repository.forget(owner, id, { baseRevision: item.revision, suppress: false, clientRequestId: `req_kernel_${randomUUID().replaceAll("-", "")}` });
        return true;
      } catch (error: unknown) {
        console.warn("[memory/kernel] Forget failed:", error instanceof Error ? error.name : "UnknownError");
        return false;
      }
    },
    list: async (limit) => (await port.list(owner, limit)).map(view),
  };
}

/**
 * Runs the one-time legacy import in the background after startup; a failure is logged and retried next boot.
 * Never blocks the listener and never touches the SQLite file.
 */
export function scheduleLegacyKernelMemoryImport(chats: ChatRepository | null, ownerId: string | undefined,
  readLegacy: () => readonly LegacyKernelMemory[]): void {
  if (!chats || !ownerId || !/^[A-Za-z0-9_-]{1,256}$/.test(ownerId)) return;
  setImmediate(() => {
    void importLegacyKernelMemories(chats.kysely as never, { type: "personal", ownerId }, readLegacy).then((result) => {
      if (!result.skipped) console.info("[memory] Imported legacy kernel memories:", result.imported);
    }).catch((error: unknown) => {
      console.warn("[memory] Legacy kernel memory import failed; retrying next boot:", error instanceof Error ? error.name : "UnknownError");
    });
  });
}
