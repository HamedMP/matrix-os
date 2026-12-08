import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import type { KernelMemoryPort } from "@matrix-os/kernel";
import type { ChatRepository } from "../chat/repository.js";
import { ws5GateEnabled } from "../chat/ws5-gates.js";
import { MemoryLearningService } from "./learning.js";
import { importLegacyKernelMemories, type LegacyKernelMemory } from "./legacy-kernel-import.js";
import { MemoryRepository } from "./repository.js";

/**
 * The kernel's memory tools on Postgres (C4), bound to the computer's owner. Without a chat database or an owner id
 * the kernel keeps its shipped legacy store. With one, the port is `active()` while the Studio chat flag is on and,
 * durably, once the legacy store was imported (memory_settings.legacy_import_at): turning the flag off later never
 * sends the kernel back to the stale SQLite copy.
 */
export function createKernelMemoryPort(chats: ChatRepository | null, ownerId: string | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env): KernelMemoryPort | undefined {
  if (!chats || !ownerId || !/^[A-Za-z0-9_-]{1,256}$/.test(ownerId)) return undefined;
  const owner = { type: "personal" as const, ownerId };
  const repository = new MemoryRepository(chats.kysely as never);
  const learning = new MemoryLearningService(chats.kysely as never, repository);
  const view = (item: { id: string; content: string; kind: string; pinned: boolean }) => ({ id: item.id, content: item.content, kind: item.kind, pinned: item.pinned });
  let imported = false;
  return {
    async active() {
      if (imported || ws5GateEnabled("studio_v2_chat", env)) return true;
      const row = await sql<{ at: string | null }>`SELECT legacy_import_at::text AS at FROM memory_settings
        WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId}`.execute(chats.kysely);
      imported = Boolean(row.rows[0]?.at);
      return imported;
    },
    async remember(content, kind) {
      const outcome = await learning.remember(owner, null, { content, kind });
      if (!outcome.stored) return { stored: false, text: outcome.text };
      return { stored: true, text: outcome.state === "active" ? "Remembered." : "Saved as a suggestion for the owner to keep or dismiss in Memory." };
    },
    // The kernel works outside any project: project-scoped memories never reach its prompt or recall (Memory shows them).
    recall: async (query, limit, kind) => (await repository.listForConsumer(owner,
      { excludePrivate: false, ...(query.trim() ? { q: query.trim().slice(0, 200) } : {}) }, kind ? 100 : limit))
      .filter((item) => !kind || item.kind === kind).slice(0, limit).map(view),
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
    list: async (limit, kind) => (await repository.listForConsumer(owner, { excludePrivate: false }, kind ? 100 : limit))
      .filter((item) => !kind || item.kind === kind).slice(0, limit).map(view),
  };
}

/**
 * Runs the one-time legacy import in the background after startup; a failure is logged and retried next boot.
 * Never blocks the listener and never touches the SQLite file.
 */
export function scheduleLegacyKernelMemoryImport(chats: ChatRepository | null, ownerId: string | undefined,
  readLegacy: () => readonly LegacyKernelMemory[], env: Readonly<Record<string, string | undefined>> = process.env): void {
  // Import only once Postgres takes over (same gate as the port); before that the legacy store stays the truth.
  if (!ws5GateEnabled("studio_v2_chat", env)) return;
  if (!chats || !ownerId || !/^[A-Za-z0-9_-]{1,256}$/.test(ownerId)) return;
  setImmediate(() => {
    void importLegacyKernelMemories(chats.kysely as never, { type: "personal", ownerId }, readLegacy).then((result) => {
      if (!result.skipped) console.info("[memory] Imported legacy kernel memories:", result.imported);
    }).catch((error: unknown) => {
      console.warn("[memory] Legacy kernel memory import failed; retrying next boot:", error instanceof Error ? error.name : "UnknownError");
    });
  });
}
