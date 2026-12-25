import { createContext, useContext, useMemo } from "react";

import type { MarkdownFiles } from "@/lib/chat-markdown";
import { isChatFileCode, isChatFileLink } from "@/lib/computer-files";

/** Opens the file a link in the message names. */
export type OpenChatFile = (target: string, messageId: string) => void;

const OpenChatFileContext = createContext<OpenChatFile | null>(null);

/**
 * The screen of a person's own chat provides this around its message list.
 * Without it, links to files are text, as in a chat someone else shared: the
 * files are on their computer.
 */
export const OpenChatFileProvider = OpenChatFileContext.Provider;

/** The files a message's text may open. */
export function useMessageFiles(messageId: string): MarkdownFiles | undefined {
  const open = useContext(OpenChatFileContext);
  return useMemo(() => open ? {
    isLink: isChatFileLink,
    isCode: isChatFileCode,
    open: (target) => open(target, messageId),
  } : undefined, [open, messageId]);
}
