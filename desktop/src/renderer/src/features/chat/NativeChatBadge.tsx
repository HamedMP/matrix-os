import { chatImportSourceVersionUrl } from "@matrix-os/ui";
import { createContext, useContext, useEffect, useMemo, useRef, type PropsWithChildren } from "react";
import { chatMessageVersionUrl, chatReadStateVersionUrl } from "@matrix-os/contracts";
import { createCanonicalChatClient, createCanonicalChatEventSource, type CanonicalChatClient, type CanonicalChatEventSource } from "../../lib/canonical-chat-client";
import { wireCanonicalChatBadge } from "../../lib/canonical-chat-badge";
import type { ApiClient } from "../../lib/api";
import { invoke } from "../../lib/operator";
import { useConnection } from "../../stores/connection";

interface NativeChatBinding {
  api: ApiClient;
  authGeneration: number;
  runtimeSlot: string;
  client: CanonicalChatClient;
  eventSource: CanonicalChatEventSource;
}

const NativeChatContext = createContext<NativeChatBinding | null>(null);
export const useNativeChatBinding = () => useContext(NativeChatContext);

/** Keep the badge and Studio navigation on one native stream, even with no Chat open. */
export function NativeChatEventsProvider({ children }: PropsWithChildren) {
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const status = useConnection((state) => state.status);
  const binding = useMemo<NativeChatBinding | null>(() => {
    if (!api || !runtimeSlot || status !== "signed-in" || !window.operator) return null;
    const scoped = api.forSession({ runtimeSlot, authGeneration });
    return { api, authGeneration, runtimeSlot, client: createCanonicalChatClient(scoped),
      eventSource: createCanonicalChatEventSource({
        openStream({ cursor, signal }) {
          return scoped.openStream(chatImportSourceVersionUrl(chatReadStateVersionUrl(chatMessageVersionUrl("/api/chats/events"))), {
            accept: "text/event-stream", signal, timeoutMs: 5 * 60 * 1000,
            headers: { "x-matrix-chat-protocol": "2", ...(cursor === undefined ? {} : { "last-event-id": String(cursor) }) },
          });
        },
      }),
    };
  }, [api, runtimeSlot, authGeneration, status]);
  const activeSource = useRef<CanonicalChatEventSource | null>(null);
  useEffect(() => {
    if (!binding) return;
    const { client, eventSource, runtimeSlot, authGeneration } = binding;
    activeSource.current = eventSource;
    const disposeBadge = wireCanonicalChatBadge({
      client, eventSource,
      setBadge: async (count) => { await invoke("badge:set", { count, session: { runtimeSlot, authGeneration } }); },
    });
    void eventSource.start();
    return () => {
      disposeBadge();
      if (activeSource.current === eventSource) activeSource.current = null;
      // StrictMode can restore the same source immediately, before this disposal.
      queueMicrotask(() => { if (activeSource.current !== eventSource) eventSource.dispose(); });
    };
  }, [binding]);
  return <NativeChatContext.Provider value={binding}>{children}</NativeChatContext.Provider>;
}
