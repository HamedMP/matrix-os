"use client";

import { useEffect, useEffectEvent, useRef } from "react";
import type { RuntimeSummary } from "@matrix-os/contracts";
import { RuntimeSummarySchema } from "@matrix-os/contracts";
import { deriveAgentInbox } from "../agent-inbox-model.js";
import type { TerminalTabFacts } from "../terminal-agents/attention.js";
import { useMatrixAgentStore } from "./matrix-agent-store.js";

export const MATRIX_AGENT_FEED_INTERVAL_MS = 30_000;
/** Needs age out after 24 h; re-derive often enough that a stale badge never lingers. */
const ATTENTION_TICK_MS = 60_000;

// swarm-stub: `agents.inbox.counts` + `agents.stream.subscribe({ cursor })` from WS-4.
// Until they land, the rabbit derives the same `AgentInboxModel` the Desktop inbox
// shows, from the bounded runtime summary plus live terminal-agent facts.
/**
 * Keeps the agent store's inbox fresh: on mount, every 30 s while the page is visible,
 * on becoming visible, and on every terminal-agent change. Failures keep the last model.
 */
export function useMatrixAgentInboxFeed({ load, terminalTabs, enabled = true, intervalMs = MATRIX_AGENT_FEED_INTERVAL_MS }: {
  load(): Promise<unknown>;
  terminalTabs?: Readonly<Record<string, TerminalTabFacts>>;
  enabled?: boolean;
  intervalMs?: number;
}): void {
  const store = useMatrixAgentStore();
  // The last good summary; terminal-agent changes re-derive from it without a refetch.
  const summaryRef = useRef<RuntimeSummary | null>(null);
  const readTabs = useEffectEvent(() => terminalTabs);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let inFlight = false;
    const publish = () => { if (active) store.setInbox(deriveAgentInbox({ summary: summaryRef.current, terminalTabs: readTabs() })); };
    const refresh = async () => {
      if (inFlight || (typeof document !== "undefined" && document.visibilityState === "hidden")) return;
      inFlight = true;
      try {
        const summary = RuntimeSummarySchema.parse(await load());
        if (!active) return;
        summaryRef.current = summary;
        publish();
      } catch (error: unknown) {
        const category = error instanceof Error && ["AbortError", "TimeoutError", "ZodError"].includes(error.name) ? error.name : "Error";
        console.warn("[matrix-agent] inbox load failed:", category);
      } finally { inFlight = false; }
    };
    void refresh();
    const timer = setInterval(() => { void refresh(); }, intervalMs);
    const tick = setInterval(() => store.refreshAttention(), ATTENTION_TICK_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      clearInterval(timer);
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, intervalMs, load, store]);

  // Live terminal agents change between summaries; fold them in without a refetch.
  useEffect(() => {
    if (!enabled) return;
    if (!summaryRef.current && !terminalTabs) return;
    store.setInbox(deriveAgentInbox({ summary: summaryRef.current, terminalTabs }));
  }, [enabled, store, terminalTabs]);
}
