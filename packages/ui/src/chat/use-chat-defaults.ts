import { useEffect, useRef, useState } from "react";
import type { ChatDefaults } from "@matrix-os/contracts";
import { subscribeChatDefaultsChanges, type ChatDefaultsClient } from "./chat-defaults-client.js";

/**
 * The owner's Chat defaults for new-Chat selection, per client and owner/runtime scope while `studio_v2_chat` is on.
 * It re-reads after any defaults write in this window (Settings saves through the defaults client) and whenever
 * `draftKey` turns to a fresh draft, so a default saved on another device reaches the next new Chat. Conversations
 * pass `null` and never re-read for that reason. One read runs at a time; triggers during it queue one more.
 * Fails closed: off, loading, or another scope's reply reads `null`, which keeps today's device-only behaviour; a
 * failed re-read keeps the last record. Errors are logged by name only.
 */
export function useChatDefaults(
  client: Pick<ChatDefaultsClient, "get"> | null,
  enabled: boolean,
  scopeKey = "",
  draftKey: string | null = null,
): ChatDefaults | null {
  const [loaded, setLoaded] = useState<{ client: Pick<ChatDefaultsClient, "get">; scopeKey: string; defaults: ChatDefaults } | null>(null);
  const reread = useRef<() => void>(() => undefined);
  const seenDraftKey = useRef(draftKey);

  // Declared before the read effect: when the authority changes in the same commit, the fresh read below covers it.
  useEffect(() => {
    if (seenDraftKey.current === draftKey) return;
    seenDraftKey.current = draftKey;
    if (draftKey !== null) reread.current();
  }, [draftKey]);

  useEffect(() => {
    if (!client || !enabled) return;
    let current = true;
    let reading = false;
    let queued = false;
    const read = () => {
      if (!current) return;
      if (reading) {
        queued = true;
        return;
      }
      reading = true;
      client.get().then((defaults) => {
        if (current) setLoaded({ client, scopeKey, defaults });
      }).catch((error: unknown) => {
        console.warn("[chat] Chat defaults unavailable:", error instanceof Error ? error.name : "UnknownError");
      }).finally(() => {
        reading = false;
        if (queued) {
          queued = false;
          read();
        }
      });
    };
    reread.current = read;
    read();
    const unsubscribe = subscribeChatDefaultsChanges(read);
    return () => {
      current = false;
      unsubscribe();
      reread.current = () => undefined;
    };
  }, [client, enabled, scopeKey]);

  return enabled && client && loaded?.client === client && loaded.scopeKey === scopeKey ? loaded.defaults : null;
}
