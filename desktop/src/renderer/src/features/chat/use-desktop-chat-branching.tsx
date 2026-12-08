import { useMemo, useState } from "react";
import { ChatForkProvenance, ChatMemorySwitch, createMemoryClient, createWs5ChatClient, MemoryRememberedNotices, MessageActionBar, RewindConfirm, RewindMarker, useChatBranching, useChatMemoryLearning, useStudioV2Chat, type Ws5ChatRequest } from "@matrix-os/ui";
import type { ApiClient } from "../../lib/api";
import type { ConversationMessagePresentation, ConversationPresentationCallbacks } from "../../components/conversation/presentation";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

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
  const [flagSource] = useState(createDesktopFeatureFlagSource);
  const enabled = useStudioV2Chat(flagSource);
  const client = useMemo(() => (api && enabled === true ? createWs5ChatClient(desktopWs5Request(api)) : null), [api, enabled]);
  const branching = useChatBranching({ client, chatId, ...(onTranscriptChanged ? { onTranscriptChanged } : {}), ...(transcript ? { transcriptKey: `${transcript.messageCount}:${transcript.lastMessageId ?? ""}` } : {}) });
  const memoryClient = useMemo(() => (api && enabled === true ? createMemoryClient(desktopWs5Request(api)) : null), [api, enabled]);
  // Notices move to whichever message is last; dismissals are held here per chat so they stay dismissed.
  const [dismissed, setDismissed] = useState<{ chatId: string | null; ids: readonly string[] }>({ chatId, ids: [] });
  const dismissedIds = dismissed.chatId === chatId ? dismissed.ids : [];
  const onDismiss = (id: string) => setDismissed({ chatId, ids: [...dismissedIds.slice(-49), id] });
  return (openChat: (chatId: string, title?: string) => void): Pick<ConversationPresentationCallbacks, "renderMessageActions" | "renderMessageAfter"> => {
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
      renderMessageActions: (message: ConversationMessagePresentation) => message.id.startsWith("msg_") ? (
        <MessageActionBar
          onRewind={() => { void branching.rewindTo(message.id); }}
          busy={branching.busyMessageId === message.id ? "fork" : branching.rewindBusy === message.id ? "rewind" : null}
          error={branching.errorFor(message.id)}
          onFork={() => {
            void branching.fork(message.id).then((result) => {
              if (result) openChat(result.record.chat.id, result.record.chat.title);
            });
          }}
        />
      ) : null,
    };
  };
}

/** "Forked from <parent>" above a forked chat's transcript on Electron (R1). Hidden unless the flags are on. */
export function DesktopForkProvenance({ api, chatId, onOpenChat }: { api: ApiClient | null | undefined; chatId: string | null; onOpenChat(chatId: string): void }) {
  const [flagSource] = useState(createDesktopFeatureFlagSource);
  const enabled = useStudioV2Chat(flagSource);
  const request = useMemo(() => (api && enabled ? desktopWs5Request(api) : null), [api, enabled]);
  return request ? <ChatForkProvenance request={request} chatId={chatId} onOpenParent={onOpenChat} /> : null;
}

/** Electron Desktop "Remember this chat" switch for the composer toolbar (WS-5 C2). Null when the flags are off. */
export function useDesktopChatMemorySwitch(api: ApiClient | null | undefined, chatId: string | null) {
  const [flagSource] = useState(createDesktopFeatureFlagSource);
  const enabled = useStudioV2Chat(flagSource) === true;
  const client = useMemo(() => (api && enabled ? createWs5ChatClient(desktopWs5Request(api)) : null), [api, enabled]);
  const memory = useChatMemoryLearning(client, chatId);
  return client ? <ChatMemorySwitch learning={memory.learning} shared={memory.shared} error={memory.error} onChange={(next) => { void memory.set(next); }} /> : null;
}
