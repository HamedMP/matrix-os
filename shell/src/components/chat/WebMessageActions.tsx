"use client";

import { MessageActionBar, RewindMarker } from "@matrix-os/ui";
import { useWebChatBranching } from "./web-chat-branching-context";
import { setWebReplyTarget } from "./web-reply-target";

/**
 * Web Desktop / Web Canvas message actions (34.12): Fork · Rewind on hover or focus, revealed with opacity in reserved
 * space, plus the always-visible "Rewound N messages · Undo" marker at the cut.
 */
export function WebMessageActions({ messageId, messageText = "", onOpenChat }: { messageId: string; messageText?: string; onOpenChat(chatId: string): void }) {
  const branching = useWebChatBranching();
  if (!branching || !messageId.startsWith("msg_")) return null;
  const marker = branching.rewind?.throughMessageId === messageId ? branching.rewind : null;
  return (
    <>
      <div className="mt-1 opacity-0 transition-opacity duration-150 group-hover/ws5msg:opacity-100 focus-within:opacity-100 motion-reduce:transition-none">
        <MessageActionBar
          busy={branching.busyMessageId === messageId ? "fork" : branching.rewindBusy === messageId ? "rewind" : null}
          error={branching.errorFor(messageId)}
          onFork={() => { void branching.fork(messageId).then((result) => { if (result) onOpenChat(result.record.chat.id); }); }}
          onRewind={() => { void branching.rewindTo(messageId); }}
          onAskSide={() => branching.askSide(messageId)}
          onReply={() => setWebReplyTarget(branching.chatId, { messageId, label: messageText || "this message" })}
        />
      </div>
      {marker ? <RewindMarker hiddenMessages={marker.hiddenMessages} onUndo={() => { void branching.undoRewind(); }} /> : null}
    </>
  );
}
