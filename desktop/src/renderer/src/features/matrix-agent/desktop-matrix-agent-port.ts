import { formatContextPreamble, MAX_OVERLAY_TRANSCRIPT, type MatrixAgentChatPort, type MatrixAgentTranscriptItem } from "@matrix-os/ui/matrix-agent";
import { openAndFocusApp } from "../desktop-shell/app-switching";
import { useHermesChat } from "../../stores/hermes-chat";
import { useTabs } from "../../stores/tabs";
import type { ChatMessage } from "../../lib/chat";

// swarm-stub: chatAdmission.submitTurn / openChatTab from WS-5. Until they land the
// Electron agent sends through the Matrix Chat store and opens its Chat tab.
function openChat(): void {
  openAndFocusApp(() => useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false }));
}

export const desktopMatrixAgentPort: MatrixAgentChatPort = {
  submit: async ({ text, context }) => {
    const preamble = formatContextPreamble(context);
    return useHermesChat.getState().send(preamble ? `${preamble}\n\n${text}` : text);
  },
  openChatTab: ({ draft }) => {
    openChat();
    // The Chat tab has no draft hand-off yet (WS-5): a typed draft stays in the overlay
    // rather than being lost, and the overlay closes only when there was nothing to carry.
    return draft.trim() === "";
  },
};

/** The overlay's short view of the Matrix Chat, bounded and text-only. */
export function overlayTranscript(messages: readonly ChatMessage[]): MatrixAgentTranscriptItem[] {
  const items: MatrixAgentTranscriptItem[] = [];
  for (let index = messages.length - 1; index >= 0 && items.length < MAX_OVERLAY_TRANSCRIPT; index -= 1) {
    const message = messages[index]!;
    if ((message.role !== "user" && message.role !== "assistant") || message.tool || !message.content.trim()) continue;
    items.unshift({ id: message.id, role: message.role, text: message.content.slice(0, 2_000) });
  }
  return items;
}
