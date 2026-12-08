import { useEffect, useState } from "react";
import { CanonicalChatDetailResponseSchema } from "@matrix-os/contracts";
import type { Ws5ChatRequest } from "./ws5-chat-client.js";

/** "Forked from <title>" with a link back to the parent (R1, information scent). */
export function ForkProvenanceBanner({ parentTitle, onOpenParent }: { parentTitle: string; onOpenParent?: () => void }) {
  const title = parentTitle.trim() || "another chat";
  return (
    <div className="flex items-center gap-1.5 px-1 py-1 text-xs" style={{ color: "var(--text-secondary)" }} data-testid="fork-provenance">
      <span>Forked from</span>
      {onOpenParent ? (
        <button type="button" onClick={onOpenParent}
          className="truncate font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={{ color: "var(--text-primary)" }}>{title}</button>
      ) : <span className="truncate font-medium" style={{ color: "var(--text-primary)" }}>{title}</span>}
    </div>
  );
}

/**
 * Reads the open chat's fork provenance and its parent's title through the WS-5 transport, then shows the banner.
 * Renders nothing for an ordinary chat; an unreadable parent shows as "another chat" without a link.
 */
export function ChatForkProvenance({ request, chatId, onOpenParent }: {
  request: Ws5ChatRequest | null;
  chatId: string | null;
  onOpenParent(chatId: string): void;
}) {
  const [found, setFound] = useState<{ chatId: string; parentId: string; title: string; readable: boolean } | null>(null);
  useEffect(() => {
    if (!request || !chatId?.startsWith("chat_")) return;
    let live = true;
    const titleOf = async (id: string) => CanonicalChatDetailResponseSchema.parse(await request(`/api/chats/${encodeURIComponent(id)}?limit=1`, "GET")).record.chat;
    void (async () => {
      try {
        const provenance = (await titleOf(chatId)).forkProvenance;
        if (!provenance) { if (live) setFound(null); return; }
        try {
          const parent = await titleOf(provenance.parentChatId);
          if (live) setFound({ chatId, parentId: provenance.parentChatId, title: parent.title, readable: true });
        } catch (error: unknown) {
          console.warn("[chat/fork] Parent chat unavailable:", error instanceof Error ? error.name : "UnknownError");
          if (live) setFound({ chatId, parentId: provenance.parentChatId, title: "", readable: false });
        }
      } catch (error: unknown) {
        console.warn("[chat/fork] Fork provenance unavailable:", error instanceof Error ? error.name : "UnknownError");
      }
    })();
    return () => { live = false; };
  }, [request, chatId]);
  if (!found || found.chatId !== chatId) return null;
  return <ForkProvenanceBanner parentTitle={found.title}
    {...(found.readable ? { onOpenParent: () => onOpenParent(found.parentId) } : {})} />;
}
