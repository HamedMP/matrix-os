import { useRouter } from "expo-router";
import { useState } from "react";

import type { NewSessionChoice } from "@/components/studio/NewSessionSheet";
import { useCanonicalChatSession } from "@/lib/canonical-chat-session-context";
import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";
import { twoWordShellSessionName } from "@/lib/shell-session-names";
import { sessionHref } from "@/lib/studio/session-routes";

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** The tab WS-4 placed the new agent in, when its node says so (read leniently). */
function spawnedSessionRef(node: Record<string, unknown>): string | null {
  const { workspaceId, tabId } = node;
  return typeof workspaceId === "string" && workspaceId && typeof tabId === "string" && tabId ? `${workspaceId}:${tabId}` : null;
}

/** M2.11 / MB-S6: start what the New session sheet chose, then open it. The sheet stays open, with its input, on failure. */
export function useNewSession({ labelOf, refresh }: { labelOf: (computerId: string) => string; refresh: () => Promise<void> }) {
  const router = useRouter();
  const client = useMobileClient();
  const { startDraftChat } = useCanonicalChatSession();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async ({ kind, computerId, harness, task }: NewSessionChoice) => {
    if (kind === "chat") {
      setOpen(false);
      // A new session is a new conversation, never the chat that was open last.
      startDraftChat();
      router.push("/(drawer)" as never);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let sessionId: string | null;
      if (kind === "agent") {
        const name = twoWordShellSessionName();
        const result = await client.computer(computerId).agents.spawn({
          target: "tab",
          harness,
          ...(task ? { task } : {}),
          name,
          background: true,
          clientRequestId: requestId(),
        });
        sessionId = spawnedSessionRef(result.node);
      } else {
        sessionId = await client.computer(computerId).terminals.create(twoWordShellSessionName());
      }
      setOpen(false);
      await refresh();
      // An agent whose tab is not known yet still shows in the list after the refresh.
      if (sessionId) router.push(sessionHref(computerId, sessionId) as never);
    } catch (failure: unknown) {
      console.warn("[studio] new session failed", kind, failure instanceof Error ? failure.name : typeof failure);
      if (kind === "agent") {
        setError(failure instanceof FeatureUnsupportedError ? `Update Matrix on ${labelOf(computerId)} to start agents from the phone.` : "Couldn't start the agent. Try again.");
      } else {
        setError("Couldn't start a terminal. Try again.");
      }
    } finally {
      setBusy(false);
    }
  };

  return { open, show: () => { setError(null); setOpen(true); }, close: () => setOpen(false), busy, error, start };
}
