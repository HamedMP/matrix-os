import { CanonicalChatArchiveCountResponseSchema } from "@matrix-os/contracts";
import type { ComputerBinding } from "../computers/computer-binding.js";

/** Count the archived Chats on this exact owner and runtime. Invalidated bindings never publish a result. */
export async function readCanonicalChatArchiveCount(binding: ComputerBinding, signal?: AbortSignal): Promise<number> {
  const lifetime = signal ? AbortSignal.any([binding.signal, signal]) : binding.signal;
  lifetime.throwIfAborted();
  const response = await binding.request("/api/chat-navigation/archive-count", { expectedTarget: true, signal, timeoutMs: 10_000 });
  lifetime.throwIfAborted();
  if (!response.ok) throw new Error("Archived Chat count unavailable");
  const payload = await response.json();
  lifetime.throwIfAborted();
  return CanonicalChatArchiveCountResponseSchema.parse(payload).archivedCount;
}
