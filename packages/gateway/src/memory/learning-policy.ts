/**
 * Whether a fact offered through `memory_remember` is stored, and as what (spec 2783 R15, R16, L12.2, L12.3).
 * Nothing is ever stored silently: every refusal has a reason the model sees, and every stored item is visible
 * in Memory. Pure so the decision table is tested exhaustively.
 */
export type LearningRefusal = "host_off" | "paused" | "chat_off" | "shared_chat" | "suppressed";
export type LearningDecision = { store: false; reason: LearningRefusal } | { store: true; state: "active" | "suggested" };

export interface LearningFacts {
  /** `MATRIX_MEMORY_LEARNING` / `chat_memory_learning` gate. */
  hostEnabled: boolean;
  /** Owner's "Pause memory". */
  paused: boolean;
  /** The chat's "Remember this chat" switch; null when the call is not from a chat run. */
  chatLearning: "on" | "off" | null;
  /** Shared chats default to off and never learn into the owner's memory. */
  sharedChat: boolean;
  suppressed: boolean;
  /** The fact restates something the owner said in this chat. */
  grounded: boolean;
}

export function decideLearning(facts: LearningFacts): LearningDecision {
  if (!facts.hostEnabled) return { store: false, reason: "host_off" };
  if (facts.paused) return { store: false, reason: "paused" };
  if (facts.sharedChat) return { store: false, reason: "shared_chat" };
  if (facts.chatLearning === "off") return { store: false, reason: "chat_off" };
  if (facts.suppressed) return { store: false, reason: "suppressed" };
  return { store: true, state: facts.grounded ? "active" : "suggested" };
}

/** The sentence the harness sees when nothing was stored. It never contains memory content. */
export const LEARNING_REFUSAL_TEXT: Record<LearningRefusal, string> = {
  host_off: "Memory is turned off on this computer. Nothing was saved.",
  paused: "The owner paused memory. Nothing was saved.",
  chat_off: "The owner turned memory off for this chat. Nothing was saved.",
  shared_chat: "This is a shared chat, so nothing is saved to the owner's memory.",
  suppressed: "The owner asked Matrix not to learn this again. Nothing was saved.",
};
