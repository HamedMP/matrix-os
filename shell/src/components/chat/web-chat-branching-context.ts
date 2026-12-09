import { createContext, useContext } from "react";
import type { useChatBranching } from "@matrix-os/ui";

export type WebChatBranching = ReturnType<typeof useChatBranching> & { chatId: string };

/** One branching state per open chat; message actions read it instead of each holding their own. */
export const WebChatBranchingContext = createContext<WebChatBranching | null>(null);

export function useWebChatBranching(): WebChatBranching | null {
  return useContext(WebChatBranchingContext);
}
