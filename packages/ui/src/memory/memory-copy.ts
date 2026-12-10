import type { MemoryTab, MemoryTabCounts } from "@matrix-os/contracts";

/** Allowlisted UI copy. Server text is never shown verbatim. */
export const MEMORY_COPY = {
  empty: "Matrix hasn't learned anything yet",
  emptyBody: "When you tell Matrix something worth keeping, it asks first and the memory shows up here.",
  emptySearch: "No memories match your search",
  loadFailed: "Memory couldn't be loaded. Try again.",
  saveFailed: "Couldn't save that change. Try again.",
  duplicate: "Matrix already remembers this.",
  showMore: "Show more",
  forgetFailed: "Couldn't forget that memory. Try again.",
  conflict: "Changed elsewhere",
  editNote: "Edits apply everywhere this memory is used.",
  pausedBanner: "Memory is paused. Matrix won't learn anything new until you resume it.",
  pinLimit: "You can pin up to 50 memories. Unpin one first.",
} as const;

export const MEMORY_TAB_LABELS: Record<Exclude<MemoryTab, "rabbits">, string> = {
  all: "All", pinned: "Pinned", about_you: "About you", work: "Work",
};

export function memoryTabLabel(tab: Exclude<MemoryTab, "rabbits">, counts: MemoryTabCounts | null): string {
  return counts ? `${MEMORY_TAB_LABELS[tab]} ${counts[tab]}` : MEMORY_TAB_LABELS[tab];
}

/** "Used by you in chats and by 2 rabbits: Quill and Scout." Names only what is known. */
export function memoryUsedByLine(usages: ReadonlyArray<{ consumerKind: string; label?: string }>): string {
  const chats = usages.some((u) => u.consumerKind === "chat" || u.consumerKind === "kernel");
  const rabbits = usages.filter((u) => u.consumerKind === "rabbit").map((u) => u.label ?? "a rabbit");
  if (!chats && rabbits.length === 0) return "Not used anywhere yet.";
  const rabbitPart = rabbits.length === 0 ? "" : `${rabbits.length === 1 ? "1 rabbit" : `${rabbits.length} rabbits`}: ${
    rabbits.length === 1 ? rabbits[0] : `${rabbits.slice(0, -1).join(", ")} and ${rabbits.at(-1)}`}`;
  if (chats && rabbitPart) return `Used by you in chats and by ${rabbitPart}.`;
  return chats ? "Used by you in chats." : `Used by ${rabbitPart}.`;
}
