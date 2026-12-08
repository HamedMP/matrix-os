import { formatContextPreamble, MAX_OVERLAY_TRANSCRIPT, type MatrixAgentChatPort, type MatrixAgentTranscriptItem } from "@matrix-os/ui/matrix-agent";
import type { ChatState } from "@/hooks/useChatState";
import type { ChatMessage } from "@/lib/chat";

// swarm-stub: chatAdmission.submitTurn / openChatTab / resolveDefaultMatrixChat from WS-5.
// Until they land the Web agent sends through the shell's Chat state and hands drafts to
// the Chat window's composer.
export function createShellMatrixAgentPort(chat: ChatState, openChatWindow: () => void): MatrixAgentChatPort {
  const withContext = (text: string, context: Parameters<typeof formatContextPreamble>[0]) => {
    const preamble = formatContextPreamble(context);
    return preamble ? `${preamble}\n\n${text}` : text;
  };
  return {
    submit: async ({ text, context }) => (await chat.submitMessage(withContext(text, context))) !== false,
    openChatTab: ({ draft, context }) => {
      if (draft.trim()) chat.requestComposerDraft(withContext(draft, context), { merge: true });
      openChatWindow();
      return true;
    },
  };
}

/** The overlay's short view of the active Chat, bounded and text-only. */
export function overlayTranscript(messages: readonly ChatMessage[]): MatrixAgentTranscriptItem[] {
  const items: MatrixAgentTranscriptItem[] = [];
  for (let index = messages.length - 1; index >= 0 && items.length < MAX_OVERLAY_TRANSCRIPT; index -= 1) {
    const message = messages[index]!;
    if ((message.role !== "user" && message.role !== "assistant") || message.tool || !message.content.trim()) continue;
    items.unshift({ id: message.id, role: message.role, text: message.content.slice(0, 2_000) });
  }
  return items;
}
