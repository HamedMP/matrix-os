import { useCallback, useMemo, useRef, useState } from "react";
import type { CanonicalChatRecord } from "@matrix-os/contracts";
import { createWs5ChatClient, forkErrorCopy, useStudioV2Chat, wholeChatForkRequestId, wholeChatForkSettled } from "@matrix-os/ui";
import type { ApiClient } from "../../lib/api";
import { desktopWs5Request } from "./use-desktop-chat-branching";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

/**
 * Electron Desktop row menu Fork (L10.1, WS-5 B2), for this computer's own rail: forks the whole chat through its
 * latest reply and opens the fork. `fork` is null when the flags are off; a failure gives allowlisted copy.
 */
export function useDesktopRowFork(api: ApiClient | null | undefined, open: (record: CanonicalChatRecord) => void) {
  const [flagSource] = useState(createDesktopFeatureFlagSource);
  const enabled = useStudioV2Chat(flagSource) === true;
  const client = useMemo(() => (api && enabled ? createWs5ChatClient(desktopWs5Request(api)) : null), [api, enabled]);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef(open);
  opener.current = open;
  const run = useCallback((record: { chat: { id: string } }) => {
    if (!client) return;
    setError(null);
    const chatId = record.chat.id;
    void client.fork(chatId, { clientRequestId: wholeChatForkRequestId(chatId) }).then((result) => {
      wholeChatForkSettled(chatId);
      opener.current(result.record);
    }).catch((cause: unknown) => {
      console.warn("[chat] Row fork failed:", cause instanceof Error ? cause.name : "UnknownError");
      setError(forkErrorCopy(cause));
    });
  }, [client]);
  return useMemo(() => ({ fork: client ? run : null, error }), [client, run, error]);
}
