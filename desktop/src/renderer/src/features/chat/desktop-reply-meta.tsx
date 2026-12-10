import { useMemo, type ReactNode } from "react";
import type { CanonicalChatDetailResponse, CanonicalProviderCatalog } from "@matrix-os/contracts";
import { ChatReplyMeta, chatReplyMetaFor, chatReplyRuns } from "@matrix-os/ui";
import type { ConversationMessagePresentation } from "../../components/conversation/presentation";
import { useDesktopStudioV2Chat } from "./use-desktop-studio-v2-chat";

/**
 * Electron Studio's reply meta row (Figma 34.12 / 3b.3): under each settled reply, copy and "<model> · <run time>",
 * from the canonical run and the catalog the model picker reads. Undefined in the classic Chat, which keeps its layout.
 */
export function useDesktopReplyMeta(
  detail: Pick<CanonicalChatDetailResponse, "messages" | "runs"> | null | undefined,
  catalog: CanonicalProviderCatalog | null | undefined,
  copyText: (text: string) => Promise<void>,
): ((message: ConversationMessagePresentation) => ReactNode) | undefined {
  const studio = useDesktopStudioV2Chat() === true;
  const runs = useMemo(() => (studio ? chatReplyRuns(detail) : null), [studio, detail]);
  if (!runs) return undefined;
  return (message) => {
    const meta = chatReplyMetaFor(runs.get(message.id), catalog);
    const copy = message.copyText ? () => {
      copyText(message.copyText).catch((error: unknown) => console.warn("[chat] Copy failed:", error instanceof Error ? error.name : "UnknownError"));
    } : undefined;
    return meta ? <ChatReplyMeta {...meta} onCopy={copy} /> : null;
  };
}
