"use client";

import { useState } from "react";
import { createShellSessionName } from "@matrix-os/contracts";

import { parseTerminalRefKey } from "@/components/terminal/terminal-session-id";
import { createWebTerminal, spawnWebAgent, WebFeatureUnsupportedError } from "./web-mobile-data";
import type { WebNewSessionChoice } from "./WebNewSessionSheet";

/**
 * M2.11 / MB-S6 on Web Mobile, matching Native's useNewSession: start what the
 * New session sheet chose on this page's computer, then open it in place. The
 * sheet stays open, with its input, on failure.
 */
export function useWebNewSession({ gatewayUrl, computerLabel, openSession, openChat, refresh }: {
  gatewayUrl: string;
  computerLabel: string;
  /** Opens `here/<workspace:tab>` in the session view. */
  openSession: (ref: string) => void;
  openChat: () => void;
  refresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async ({ kind, harness, task }: WebNewSessionChoice) => {
    if (kind === "chat") {
      setOpen(false);
      openChat();
      return;
    }
    setBusy(true);
    setError(null);
    // Only the request sits in the try: the React Compiler can't lower `finally` or a `throw` inside `try`.
    let ref: string | null = null;
    try {
      ref = kind === "agent"
        ? await spawnWebAgent(gatewayUrl, { harness, task, name: createShellSessionName() })
        : await createWebTerminal(gatewayUrl);
    } catch (failure: unknown) {
      console.warn("[web-mobile] new session failed", kind, failure instanceof Error ? failure.name : typeof failure);
      setError(kind === "agent"
        ? failure instanceof WebFeatureUnsupportedError ? `Update Matrix on ${computerLabel} to start agents from the phone.` : "Couldn't start the agent. Try again."
        : "Couldn't start a terminal. Try again.");
      setBusy(false);
      return;
    }
    setBusy(false);
    const opened = ref !== null && Boolean(parseTerminalRefKey(ref));
    if (kind === "terminal" && !opened) {
      console.warn("[web-mobile] new session failed", kind, "NoTerminalTab");
      setError("Couldn't start a terminal. Try again.");
      return;
    }
    setOpen(false);
    refresh();
    // An agent whose tab is not known yet still shows in the list after the refresh.
    if (ref && opened) openSession(`here/${ref}`);
  };

  return {
    open,
    busy,
    error,
    show: () => { setError(null); setOpen(true); },
    setOpen,
    start,
  };
}
