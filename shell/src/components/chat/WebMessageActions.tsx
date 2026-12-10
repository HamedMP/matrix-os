"use client";

import { useState } from "react";
import { ChatForkProvenance, ChatTurnMenu, MessageActionBar, MessageCopyAction, RewindConfirm, RewindMarker, type TurnActionSource } from "@matrix-os/ui";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { useWebRevertToast } from "./web-revert-toast";
import { useWebChatBranching } from "./web-chat-branching-context";
import { setWebReplyTarget } from "./web-reply-target";
import { webWs5Request } from "./web-ws5-chat-client";
import { useWebStudioV2Chat } from "./use-web-studio-v2-chat";

/**
 * Web Desktop / Web Canvas message actions (34.12): Fork · Rewind · Reply · Copy on hover or focus, revealed with
 * opacity in reserved space, plus the always-visible "Rewound N messages · Undo" marker at the cut. A user turn adds
 * the 5.12 turn menu (Revert to this turn · Fork side chat · Copy) over the same actions.
 */
export function WebMessageActions({ messageId, messageText = "", role = "assistant", onOpenChat }: {
  messageId: string; messageText?: string; role?: "user" | "assistant"; onOpenChat(chatId: string): void;
}) {
  const branching = useWebChatBranching();
  const revertToast = useWebRevertToast((applied) => { void branching?.undoRewind(applied); });
  if (!branching || !messageId.startsWith("msg_")) return null;
  const marker = branching.rewind?.throughMessageId === messageId ? branching.rewind : null;
  const copyText = messageText ? () => navigator.clipboard.writeText(messageText) : undefined;
  const rewind = () => { void branching.rewindTo(messageId); };
  // A keyboard ⌘⌫ from the turn menu also confirms with an Undo toast; a menu pick keeps the inline marker only.
  const revert = (source: TurnActionSource) => {
    void branching.rewindTo(messageId).then((applied) => { if (applied && source === "keyboard") revertToast.show(applied); });
  };
  const bar = (
    <MessageActionBar
      busy={branching.busyMessageId === messageId ? "fork" : branching.rewindBusy === messageId ? "rewind" : null}
      error={branching.errorFor(messageId)}
      onFork={() => { void branching.fork(messageId).then((result) => { if (result) onOpenChat(result.record.chat.id); }); }}
      onRewind={rewind}
      onReply={() => setWebReplyTarget(branching.chatId, { messageId, label: messageText || "this message" })}
      copy={copyText ? <MessageCopyAction onCopy={copyText} /> : undefined}
    />
  );
  return (
    <>
      <div className="mt-1 opacity-0 transition-opacity duration-150 group-hover/ws5msg:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100 motion-reduce:transition-none">
        {role === "user"
          ? <ChatTurnMenu onRevert={revert} onForkSide={() => branching.askSide(messageId)} onCopy={copyText} menuZIndex={SHELL_Z_INDEX.popover}>{bar}</ChatTurnMenu>
          : bar}
      </div>
      {branching.pendingRewindConfirm?.messageId === messageId
        ? <RewindConfirm busy={branching.rewindBusy !== null} onConfirm={() => { void branching.confirmRewind(); }} onCancel={branching.cancelRewindConfirm} /> : null}
      {marker ? <RewindMarker hiddenMessages={marker.hiddenMessages} onUndo={() => { void branching.undoRewind(); }} /> : null}
      {revertToast.toast}
    </>
  );
}

/** "Forked from <parent>" above a forked chat's transcript on Web (R1). Hidden unless the flags are on. */
export function WebForkProvenance({ chatId, onOpenChat }: { chatId: string | null; onOpenChat(chatId: string): void }) {
  const enabled = useWebStudioV2Chat() === true;
  const [request] = useState(() => webWs5Request());
  return enabled ? <ChatForkProvenance request={request} chatId={chatId} onOpenParent={onOpenChat} /> : null;
}
