"use client";

import { useState } from "react";
import { ChatForkProvenance, MessageActionBar, MessageCopyAction, RewindConfirm, RewindMarker } from "@matrix-os/ui";
import { useWebChatBranching } from "./web-chat-branching-context";
import { setWebReplyTarget } from "./web-reply-target";
import { webWs5Request } from "./web-ws5-chat-client";
import { useWebStudioV2Chat } from "./use-web-studio-v2-chat";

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
          copy={messageText ? <MessageCopyAction onCopy={() => navigator.clipboard.writeText(messageText)} /> : undefined}
        />
      </div>
      {branching.pendingRewindConfirm?.messageId === messageId
        ? <RewindConfirm busy={branching.rewindBusy !== null} onConfirm={() => { void branching.confirmRewind(); }} onCancel={branching.cancelRewindConfirm} /> : null}
      {marker ? <RewindMarker hiddenMessages={marker.hiddenMessages} onUndo={() => { void branching.undoRewind(); }} /> : null}
    </>
  );
}

/** "Forked from <parent>" above a forked chat's transcript on Web (R1). Hidden unless the flags are on. */
export function WebForkProvenance({ chatId, onOpenChat }: { chatId: string | null; onOpenChat(chatId: string): void }) {
  const enabled = useWebStudioV2Chat() === true;
  const [request] = useState(() => webWs5Request());
  return enabled ? <ChatForkProvenance request={request} chatId={chatId} onOpenParent={onOpenChat} /> : null;
}
