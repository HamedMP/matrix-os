/**
 * `memory.search` (spec 2797 → Operations to add), backed by the kernel's
 * memory store, the same full-text recall `memory-search.ts` runs for
 * memories. Conversation summaries are left out: that reader walks files
 * synchronously, which a request may not do.
 */
import type { AppOsInput } from "@matrix-os/contracts/app-os";
import type { MemoryStore } from "@matrix-os/kernel";
import { OpError, type CallHandler } from "./types.js";

export type MemoryPort = Pick<MemoryStore, "recall">;

const DEFAULT_LIMIT = 20;

export function memoryOperations(port: MemoryPort | undefined): Record<string, CallHandler> {
  return {
    "memory.search": {
      kind: "call",
      run: async (input: AppOsInput<"memory.search">) => {
        if (!port) throw new OpError("unavailable");
        return port.recall(input.query, { limit: input.limit ?? DEFAULT_LIMIT }).map((memory) => ({
          id: memory.id.slice(0, 128),
          content: memory.content.slice(0, 2_000),
          category: (memory.category ?? "").slice(0, 60),
          source: (memory.source ?? "").slice(0, 200),
          at: memory.updatedAt ?? memory.createdAt ?? "",
        }));
      },
    },
  };
}
