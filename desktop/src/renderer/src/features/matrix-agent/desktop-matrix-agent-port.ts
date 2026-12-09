import { formatContextPreamble, type MatrixAgentChatPort } from "@matrix-os/ui/matrix-agent";
import { openAndFocusApp } from "../desktop-shell/app-switching";
import { handOffNewChatDraft } from "../chat/use-chat-composer-drafts";
import { useTabs } from "../../stores/tabs";

// swarm-stub: chatAdmission.submitTurn / openChatTab from WS-5. Until they land the
// Electron agent hands its message to the Chat tab's new-chat composer as the owner's
// own words (appended, never swapped like a suggestion), so the conversation lives in Chat.
function openChat(): void {
  openAndFocusApp(() => useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false }));
}

export const desktopMatrixAgentPort: MatrixAgentChatPort = {
  openChatTab: ({ draft, context }) => {
    if (draft.trim()) {
      const preamble = formatContextPreamble(context);
      handOffNewChatDraft(preamble ? `${preamble}\n\n${draft}` : draft);
    }
    openChat();
    return true;
  },
};
