import { z } from "zod/v4";

/**
 * M5.9 Memory controls (`3223:6951`) on phones: the per-chat "Save what I
 * learn here" switch. Reading memory per chat, the "Used in this chat" list
 * with Forget, and incognito chats have no producer yet, so they are not drawn.
 *
 * swarm-stub: mirrors WS-5's `GET/PATCH /api/chats/:id/memory-learning` answer
 * and its copy (`packages/ui/src/chat/use-chat-memory-learning.ts`,
 * `hamed/ws5-chat-memory`), read leniently. Replace with the producer's when it lands (D23).
 */
export const MobileChatLearningSchema = z.object({
  learning: z.enum(["on", "off"]),
  shared: z.boolean().default(false),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
export type MobileChatLearning = z.infer<typeof MobileChatLearningSchema>;

export const CHAT_MEMORY_OFF = "Matrix won't remember anything from this chat. It can still use what it already knows.";
export const CHAT_MEMORY_SWITCH_FAILED = "Couldn't change memory for this chat. Try again.";

/** The Memory sheet, or null where it is not offered: shared chats never learn. */
export function chatMemoryView(state: MobileChatLearning | null) {
  if (!state || state.shared) return null;
  const on = state.learning === "on";
  return {
    title: "Memory",
    subtitle: "What this chat keeps",
    save: { title: "Save what I learn here", detail: on ? "You can review each item later" : CHAT_MEMORY_OFF, value: on },
  };
}
