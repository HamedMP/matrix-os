"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { BrowserAgentTabEvent } from "@matrix-os/contracts";
import { BrowserAgentTabsError, type BrowserAgentTabsClient } from "./agent-tabs-client";

const MAX_TABS = 64;
const RECONNECT_MS = [1_000, 2_000, 5_000, 15_000];

interface AgentTabWatch {
  client: BrowserAgentTabsClient;
  signal: AbortSignal;
  feedRevision: number;
  controlPending: boolean;
}

export interface AgentTabsState {
  /** The computer's current agent tabs (an `idle` event removes one). */
  tabs: BrowserAgentTabEvent[];
  /** A Take control or Hand back request is in flight. */
  busy: boolean;
  takeControl: (tabId: string) => void;
  handBack: (tabId: string) => void;
}

/** Newer revisions only; `idle` removes the tab; at most MAX_TABS kept. */
function apply(tabs: BrowserAgentTabEvent[], event: BrowserAgentTabEvent): BrowserAgentTabEvent[] {
  const current = tabs.find((tab) => tab.tabId === event.tabId);
  if (current && current.revision >= event.revision) return tabs;
  const rest = tabs.filter((tab) => tab.tabId !== event.tabId);
  return event.phase === "idle" ? rest : [...rest, event].slice(-MAX_TABS);
}

/**
 * WS-9 C4: one computer's agent tabs, live. Loads the list, follows the ordered feed
 * (reconnecting with the last revision, refetching on `resync_required`), and sends
 * Take control / Hand back. Stops everything when the client changes or on unmount.
 */
export function useAgentTabs(client: BrowserAgentTabsClient | null): AgentTabsState {
  const [tabs, setTabs] = useState<BrowserAgentTabEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const watchRef = useRef<AgentTabWatch | null>(null);
  const [shownFor, setShownFor] = useState(client);
  if (shownFor !== client) {
    setShownFor(client);
    setTabs([]);
    setBusy(false);
  }

  useEffect(() => {
    if (!client) return;
    const controller = new AbortController();
    const watch: AgentTabWatch = { client, signal: controller.signal, feedRevision: 0, controlPending: false };
    watchRef.current = watch;
    const receive = (event: BrowserAgentTabEvent) => {
      if (watch.signal.aborted || event.revision <= watch.feedRevision) return;
      watch.feedRevision = event.revision;
      setTabs((current) => apply(current, event));
    };
    const load = async () => {
      const listed = await client.list();
      if (watch.signal.aborted) return;
      watch.feedRevision = listed.revision;
      setTabs(listed.tabs.filter((tab) => tab.phase !== "idle").slice(-MAX_TABS));
    };
    void (async () => {
      let attempt = 0;
      let needsList = true;
      while (!controller.signal.aborted) {
        try {
          if (needsList) { await load(); needsList = false; }
          if (watch.signal.aborted) return;
          await client.subscribe(receive, { signal: watch.signal, afterRevision: watch.feedRevision });
          attempt = 0;
        } catch (error: unknown) {
          if (controller.signal.aborted) return;
          if (error instanceof BrowserAgentTabsError && error.code === "resync_required") { needsList = true; continue; }
          console.warn("[browser] Agent tabs feed failed:", error instanceof BrowserAgentTabsError ? error.code : error instanceof Error ? error.name : "UnknownError");
          needsList = true;
        }
        if (controller.signal.aborted) return;
        const delay = RECONNECT_MS[Math.min(attempt, RECONNECT_MS.length - 1)]!;
        attempt += 1;
        await new Promise<void>((resolve) => {
          const end = () => {
            clearTimeout(timer);
            watch.signal.removeEventListener("abort", end);
            resolve();
          };
          const timer = setTimeout(end, delay);
          watch.signal.addEventListener("abort", end, { once: true });
        });
      }
    })();
    return () => {
      controller.abort();
      if (watchRef.current === watch) watchRef.current = null;
    };
  }, [client]);

  const control = useCallback((tabId: string, action: "take" | "hand") => {
    const watch = watchRef.current;
    if (!client || !watch || watch.client !== client || watch.signal.aborted || watch.controlPending) return;
    watch.controlPending = true;
    setBusy(true);
    void (action === "take" ? client.takeControl(tabId) : client.handBack(tabId))
      .then((event) => {
        // A control reply can arrive behind the feed. Keep the feed cursor
        // independent so a reply can neither revive a removed tab nor skip replay.
        if (watch.signal.aborted || event.revision <= watch.feedRevision) return;
        setTabs((current) => apply(current, event));
      })
      .catch((error: unknown) => {
        // The feed carries the real state; a refused transition (control_conflict) changes nothing here.
        if (!watch.signal.aborted) console.warn("[browser] Agent tab control failed:", error instanceof BrowserAgentTabsError ? error.code : error instanceof Error ? error.name : "UnknownError");
      })
      .finally(() => {
        watch.controlPending = false;
        if (!watch.signal.aborted) setBusy(false);
      });
  }, [client]);

  return {
    tabs,
    busy,
    takeControl: useCallback((tabId: string) => control(tabId, "take"), [control]),
    handBack: useCallback((tabId: string) => control(tabId, "hand"), [control]),
  };
}
