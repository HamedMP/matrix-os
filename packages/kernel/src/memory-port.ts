/**
 * MemoryPort for the kernel (spec 2783 C4): the kernel's remember/recall/forget/list_memories tools read and write
 * the owner's Postgres memory through this port, injected at registration time. It is bound to the computer's owner.
 */
export type KernelMemoryKind = "preference" | "fact" | "instruction" | "episode";
export interface KernelMemoryItem { id: string; content: string; kind: string; pinned: boolean }

export interface KernelMemoryPort {
  /**
   * Whether Postgres is the owner's memory store. Durable: once the legacy store was imported it stays true whatever
   * the flags say, so a fact forgotten in Memory can never come back from the stale SQLite copy.
   */
  active(): Promise<boolean>;
  /** Applies Pause, suppression and the host switch; the text says what happened, never echoing secrets. */
  remember(content: string, kind: KernelMemoryKind): Promise<{ stored: boolean; text: string }>;
  /** `kind` filters before the limit, so a category request returns only that kind. */
  recall(query: string, limit: number, kind?: KernelMemoryKind): Promise<KernelMemoryItem[]>;
  forget(id: string): Promise<boolean>;
  list(limit: number, kind?: KernelMemoryKind): Promise<KernelMemoryItem[]>;
}

/**
 * The port every live kernel memory read and write must use, or undefined while the legacy store is still the truth.
 * A failed check rejects: the caller must not fall back to the legacy store on an error.
 */
export async function liveKernelMemoryPort(port: KernelMemoryPort | undefined): Promise<KernelMemoryPort | undefined> {
  return port && await port.active() ? port : undefined;
}

/** Legacy kernel categories map onto Matrix memory kinds. */
export function kernelMemoryKind(category: string | undefined): KernelMemoryKind {
  if (category === "preference" || category === "instruction") return category;
  if (category === "context") return "episode";
  return "fact";
}
