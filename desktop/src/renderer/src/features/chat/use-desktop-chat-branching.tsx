import { useMemo, useState } from "react";
import { BtwSheet, ChatForkProvenance, ChatMemorySwitch, ChatTurnMenu, createMemoryClient, createWs5ChatClient, MemoryRememberedNotices, MessageActionBar, MessageCopyAction, RewindConfirm, RewindMarker, rewoundMessagesLabel, useBtwSideChat, useChatBranching, useChatMemoryLearning, type TurnActionSource, type Ws5ChatRequest } from "@matrix-os/ui";
import { toast } from "sonner";
import type { ApiClient } from "../../lib/api";
import type { ConversationMessagePresentation, ConversationPresentationCallbacks } from "../../components/conversation/presentation";
import { useDesktopStudioV2Chat } from "./use-desktop-studio-v2-chat";
import { DESKTOP_Z_INDEX } from "../../design/layering";

/** Adapts the desktop API client to the WS-5 SDK transport. */
export function desktopWs5Request(api: ApiClient): Ws5ChatRequest {
  return (path, method, body) => {
    switch (method) {
      case "GET": return api.get(path);
      case "POST": return api.post(path, body ?? {});
      case "PATCH": return api.patch(path, body ?? {});
      case "PUT": return api.put(path, body ?? {});
      case "DELETE": return api.delete(path, body);
    }
  };
}

/**
 * Electron Desktop wiring for the 34.12 message action bar (WS-5 A1). Returns transcript callbacks to spread into
 * the canonical transcript; empty when the flags are off, so nothing renders.
 */
export function useDesktopChatBranching(api: ApiClient | null | undefined, chatId: string | null, onTranscriptChanged?: () => void,
  transcript?: { lastMessageId: string | undefined; messageCount: number; remembered?: number }) {
  const enabled = useDesktopStudioV2Chat();
  const client = useMemo(() => (api && enabled === true ? createWs5ChatClient(desktopWs5Request(api)) : null), [api, enabled]);
  const branching = useChatBranching({ client, chatId, ...(onTranscriptChanged ? { onTranscriptChanged } : {}), ...(transcript ? { transcriptKey: `${transcript.messageCount}:${transcript.lastMessageId ?? ""}` } : {}) });
  const memoryClient = useMemo(() => (api && enabled === true ? createMemoryClient(desktopWs5Request(api)) : null), [api, enabled]);
  // Notices move to whichever message is last; dismissals are held here per chat so they stay dismissed.
  const [dismissed, setDismissed] = useState<{ chatId: string | null; ids: readonly string[] }>({ chatId, ids: [] });
  const dismissedIds = dismissed.chatId === chatId ? dismissed.ids : [];
  const onDismiss = (id: string) => setDismissed({ chatId, ids: [...dismissedIds.slice(-49), id] });
  const btw = useBtwSideChat(client, chatId);
  /** A3: the message the next send replies to (cleared when sent or cancelled). */
  const [reply, setReply] = useState<{ chatId: string; messageId: string; label: string } | null>(null);
  const activeReply = reply && reply.chatId === chatId ? reply : null;
  /** A5: the composer's /btw handler and the side chat, docked by the workspace as its right panel (Figma 5.12). */
  const side = client && chatId ? {
    reply: activeReply ? { messageId: activeReply.messageId, label: activeReply.label, clear: () => setReply(null) } : null,
    onBtw: (question: string) => { void btw.ask(question); },
    panel: (onSendToMain: (text: string) => void) => <BtwSheet open={btw.open} asking={btw.asking} error={btw.error} onRetry={btw.retry}
      revision={btw.revision} chatId={chatId} client={btw.panelClient} onClose={btw.close} onSendToMain={onSendToMain} />,
  } : null;
  const callbacks = (openChat: (chatId: string, title?: string) => void, copyText?: (text: string) => Promise<void>): Pick<ConversationPresentationCallbacks, "renderMessageActions" | "renderMessageAfter"> => {
    if (!client) return {};
    return {
      renderMessageAfter: (message: ConversationMessagePresentation) => (
        <>
          {branching.pendingRewindConfirm?.messageId === message.id
            ? <RewindConfirm busy={branching.rewindBusy !== null} onConfirm={() => { void branching.confirmRewind(); }} onCancel={branching.cancelRewindConfirm} /> : null}
          {branching.rewind?.throughMessageId === message.id
            ? <RewindMarker hiddenMessages={branching.rewind.hiddenMessages} onUndo={() => { void branching.undoRewind(); }} /> : null}
          {transcript && message.id === transcript.lastMessageId
            ? <MemoryRememberedNotices client={memoryClient} chatId={chatId} refreshKey={`${transcript.messageCount}:${transcript.lastMessageId ?? ""}:${transcript.remembered ?? 0}`} dismissed={dismissedIds} onDismiss={onDismiss} /> : null}
        </>
      ),
      renderMessageActions: (message: ConversationMessagePresentation) => {
        if (!message.id.startsWith("msg_")) return null;
        const rewind = () => { void branching.rewindTo(message.id); };
        const copy = copyText && message.copyText ? () => copyText(message.copyText) : undefined;
        const bar = (
          <MessageActionBar
            onRewind={rewind}
            onReply={() => { if (chatId) setReply({ chatId, messageId: message.id, label: message.copyText || "this message" }); }}
            copy={copy ? <MessageCopyAction onCopy={copy} /> : undefined}
            busy={branching.busyMessageId === message.id ? "fork" : branching.rewindBusy === message.id ? "rewind" : null}
            error={branching.errorFor(message.id)}
            onFork={() => {
              void branching.fork(message.id).then((result) => {
                if (result) openChat(result.record.chat.id, result.record.chat.title);
              });
            }}
          />
        );
        // A keyboard ⌘⌫ from the turn menu also confirms with an Undo toast (Sonner, Electron's toast host); a menu
        // pick keeps the inline "Rewound N messages · Undo" marker only. Undo targets this exact rewind.
        const revert = (source: TurnActionSource) => {
          void branching.rewindTo(message.id).then((applied) => {
            if (!applied || source !== "keyboard") return;
            toast(rewoundMessagesLabel(applied.hiddenMessages), { action: { label: "Undo", onClick: () => { void branching.undoRewind(applied); } } });
          });
        };
        // 5.12 turn menu on user turns: Revert to this turn · Fork side chat · Copy, keys local to the turn.
        return message.role === "user"
          ? <ChatTurnMenu onRevert={revert} onForkSide={() => { void btw.ask("", message.id); }} onCopy={copy} menuZIndex={DESKTOP_Z_INDEX.popover}>{bar}</ChatTurnMenu>
          : bar;
      },
    };
  };
  return Object.assign(callbacks, { side });
}

/** Electron Desktop "Remember this chat" switch for the composer toolbar (WS-5 C2). Null when the flags are off. */
export function useDesktopChatMemorySwitch(api: ApiClient | null | undefined, chatId: string | null) {
  const enabled = useDesktopStudioV2Chat() === true;
  const client = useMemo(() => (api && enabled ? createWs5ChatClient(desktopWs5Request(api)) : null), [api, enabled]);
  const memory = useChatMemoryLearning(client, chatId);
  return client ? <ChatMemorySwitch learning={memory.learning} shared={memory.shared} error={memory.error} onChange={(next) => { void memory.set(next); }} /> : null;
}

/** "Forked from <parent>" above a forked chat's transcript on Electron (R1). Hidden unless the flags are on. */
export function DesktopForkProvenance({ api, chatId, onOpenChat }: { api: ApiClient | null | undefined; chatId: string | null; onOpenChat(chatId: string): void }) {
  const enabled = useDesktopStudioV2Chat() === true;
  const request = useMemo(() => (api && enabled ? desktopWs5Request(api) : null), [api, enabled]);
  return request ? <ChatForkProvenance request={request} chatId={chatId} onOpenParent={onOpenChat} /> : null;
}
