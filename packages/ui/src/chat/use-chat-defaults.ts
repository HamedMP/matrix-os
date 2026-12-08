import { useEffect, useState } from "react";
import type { ChatDefaults } from "@matrix-os/contracts";
import type { ChatDefaultsClient } from "./chat-defaults-client.js";

/**
 * The owner's Chat defaults for new-Chat selection, loaded once per client and owner/runtime scope while
 * `studio_v2_chat` is on. Fails closed: off, loading, another scope's reply, or any error reads `null`, which keeps
 * today's device-only behaviour. Errors are logged by name only.
 */
export function useChatDefaults(client: Pick<ChatDefaultsClient, "get"> | null, enabled: boolean, scopeKey = ""): ChatDefaults | null {
  const [loaded, setLoaded] = useState<{ client: Pick<ChatDefaultsClient, "get">; scopeKey: string; defaults: ChatDefaults } | null>(null);
  useEffect(() => {
    if (!client || !enabled) return;
    let current = true;
    client.get().then((defaults) => {
      if (current) setLoaded({ client, scopeKey, defaults });
    }).catch((error: unknown) => {
      console.warn("[chat] Chat defaults unavailable:", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { current = false; };
  }, [client, enabled, scopeKey]);
  return enabled && client && loaded?.client === client && loaded.scopeKey === scopeKey ? loaded.defaults : null;
}
