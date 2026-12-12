import type { AgentContextRef } from "./context.js";

// swarm-stub: chatAdmission.submitTurn, openChatTab and resolveDefaultMatrixChat from WS-5
// (`packages/client/src/chat/**`). Each renderer adapts its current Chat client to this
// port; the integrator swaps the adapters, never the overlay, when WS-5 lands.
/** What the Matrix agent overlay needs from Chat. One agent: the overlay and the side panel share it. */
export interface MatrixAgentChatPort {
  /**
   * Submits one turn to the default Matrix Chat. Resolves true once the server accepted it;
   * false keeps the draft. Absent where a renderer cannot send from the overlay yet, in which
   * case sending continues in the Chat tab.
   */
  submit?: (turn: { text: string; context: AgentContextRef[] }) => Promise<boolean>;
  /** Moves the conversation into a Chat tab with this draft (OV-5). False when there is nowhere to open it. */
  openChatTab: (handoff: { draft: string; context: AgentContextRef[] }) => boolean;
}

/** A short, bounded view of the agent's reply stream, shown in the overlay after a send. */
export interface MatrixAgentTranscriptItem {
  id: string;
  role: "user" | "assistant";
  text: string;
}

export const MAX_OVERLAY_TRANSCRIPT = 6;
