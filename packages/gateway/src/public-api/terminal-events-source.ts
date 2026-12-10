import { randomUUID } from "node:crypto";
import { AppOsTerminalChangeSchema } from "@matrix-os/contracts/app-os";
import { createStreamReplayLog, type PublicSseEvent } from "@matrix-os/contracts/public-api";
import { isHerdrTerminalRef } from "@matrix-os/contracts/herdr-terminals";
import { terminalRuntimeOwnerAccess } from "../shell/index.js";
import type { TerminalEventHub, TerminalEventSubscription } from "../terminal-agent/events.js";
import { MAX_STREAMS_TOTAL, registerStreamSource } from "./streams.js";
import type { EventFrame } from "./stream-subscriber.js";

type TerminalChange = PublicSseEvent<"terminal.events">;
const newLog = () => createStreamReplayLog<TerminalChange>({ epoch: randomUUID().replaceAll("-", "").slice(0, 24) });

/** Bridge the computer owner's canonical terminal facts to a single S5 replay log. */
export function registerTerminalEventsSource(hub: TerminalEventHub, ownerIds: readonly string[]) {
  let log = newLog();
  let subscription: TerminalEventSubscription | undefined;
  // Bounded by SSE admission. A subscriber leaves on cancel, eviction or gateway close.
  const listeners = new Map<(frame: EventFrame<TerminalChange>) => void, () => void>();

  function start() {
    // Listen through client disconnects so their cursors stay usable.
    subscription ??= hub.subscribe({
      // Neither Herdr terminals nor adopted Herdr spaces (spec 2772 herdr-import) reach the public API.
      visible: (ref) => !isHerdrTerminalRef(ref) && !hub.isHerdrWorkspace?.(ref.workspaceId),
      send(frame) {
        if (frame.type === "heartbeat") subscription?.touch();
        if (frame.type !== "event") return;
        const change = AppOsTerminalChangeSchema.safeParse(frame.event);
        if (!change.success) return;
        const cursorFrame = log.append(change.data);
        for (const [listener, end] of listeners) {
          try { listener(cursorFrame); }
          catch (error: unknown) {
            console.warn("[public-api] terminal event delivery failed", error instanceof Error ? error.name : "UnknownError");
            listeners.delete(listener);
            end();
          }
        }
      },
      close() {
        subscription = undefined;
        // A new upstream snapshot cannot replay changes that happened during the outage.
        log = newLog();
        for (const end of listeners.values()) end();
      },
    });
  }

  const unregister = registerStreamSource<TerminalChange>("terminal.events", {
    log(principal) {
      if (terminalRuntimeOwnerAccess(principal, ownerIds) !== "allowed") return null;
      start();
      return log;
    },
    matches(input, { ref }) {
      return (!("workspaceId" in input) || input.workspaceId === undefined || input.workspaceId === ref.workspaceId)
        && (!("tabId" in input) || input.tabId === undefined || input.tabId === ref.tabId);
    },
    subscribe(_principal, listener, end) {
      if (listeners.size >= MAX_STREAMS_TOTAL) throw new Error("Terminal SSE capacity reached");
      listeners.set(listener, end);
      return () => { listeners.delete(listener); };
    },
  });
  return () => {
    unregister();
    subscription?.close();
    subscription = undefined;
  };
}
