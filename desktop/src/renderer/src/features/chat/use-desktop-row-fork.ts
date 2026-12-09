import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CanonicalChatRecord } from "@matrix-os/contracts";
import { createWs5ChatClient, forkErrorCopy, useStudioV2Chat, wholeChatForkRequestId, wholeChatForkSettled } from "@matrix-os/ui";
import type { ApiClient } from "../../lib/api";
import { desktopWs5Request } from "./use-desktop-chat-branching";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

/**
 * Forks a whole chat through its latest reply and resolves with the fork's record; rejects on failure. Null when the
 * flags are off. A retry for the same chat reuses its request id until a fork settles.
 */
function useWholeChatFork(api: ApiClient | null | undefined) {
  const [flagSource] = useState(createDesktopFeatureFlagSource);
  const enabled = useStudioV2Chat(flagSource) === true;
  const client = useMemo(() => (api && enabled ? createWs5ChatClient(desktopWs5Request(api)) : null), [api, enabled]);
  return useMemo(() => (client ? async (chatId: string): Promise<CanonicalChatRecord> => {
    const result = await client.fork(chatId, { clientRequestId: wholeChatForkRequestId(chatId) });
    wholeChatForkSettled(chatId);
    return result.record;
  } : null), [client]);
}

/**
 * Electron Desktop row menu Fork (L10.1, WS-5 B2), for this computer's own rail: forks the whole chat through its
 * latest reply and opens the fork. `fork` is null when the flags are off; a failure gives allowlisted copy.
 */
export function useDesktopRowFork(api: ApiClient | null | undefined, open: (record: CanonicalChatRecord) => void) {
  const forkWhole = useWholeChatFork(api);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef(open);
  useLayoutEffect(() => { opener.current = open; });
  const run = useCallback((record: { chat: { id: string } }) => {
    if (!forkWhole) return;
    setError(null);
    void forkWhole(record.chat.id).then((fork) => { opener.current(fork); }).catch((cause: unknown) => {
      console.warn("[chat] Row fork failed:", cause instanceof Error ? cause.name : "UnknownError");
      setError(forkErrorCopy(cause));
    });
  }, [forkWhole]);
  return useMemo(() => ({ fork: forkWhole ? run : null, error }), [forkWhole, run, error]);
}

/**
 * "Fork with another model" recovery on Electron (spec 2783 R1): forks the chat as it is loaded when the owner clicks
 * (not as it was when the notice first rendered) and opens the fork. The action rejects on failure, so the notice
 * shows its error and keeps the action. Null when the flags are off.
 */
export function useDesktopRecoveryFork(
  api: ApiClient | null | undefined,
  detail: { record: CanonicalChatRecord } | null | undefined,
  open: (record: CanonicalChatRecord) => void,
): (() => Promise<void>) | null {
  const forkWhole = useWholeChatFork(api);
  const latest = useRef(detail);
  const opener = useRef(open);
  // Updated after each commit, never during render; the action runs on a click, after the latest commit.
  useLayoutEffect(() => { latest.current = detail; opener.current = open; });
  return useMemo(() => (forkWhole ? async () => {
    const current = latest.current;
    if (!current) throw new Error("ChatUnavailable");
    opener.current(await forkWhole(current.record.chat.id));
  } : null), [forkWhole]);
}
