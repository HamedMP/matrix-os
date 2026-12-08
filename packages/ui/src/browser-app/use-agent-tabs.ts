"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { BrowserAgentTabEvent } from "@matrix-os/contracts";
import { BrowserAgentTabsError, type BrowserAgentTabsClient } from "./agent-tabs-client";

const MAX_TABS = 64;
const RECONNECT_MS = [1_000, 2_000, 5_000, 15_000];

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
  const revision = useRef(0);
  const [shownFor, setShownFor] = useState(client);
  if (shownFor !== client) {
    setShownFor(client);
    setTabs([]);
    setBusy(false);
  }

  useEffect(() => {
    if (!client) return;
    const controller = new AbortController();
    revision.current = 0;
    const receive = (event: BrowserAgentTabEvent) => {
      revision.current = Math.max(revision.current, event.revision);
      setTabs((current) => apply(current, event));
    };
    const load = async () => {
      const listed = await client.list();
      revision.current = listed.revision;
      setTabs(listed.tabs.filter((tab) => tab.phase !== "idle").slice(-MAX_TABS));
    };
    void (async () => {
      let attempt = 0;
      let needsList = true;
      while (!controller.signal.aborted) {
        try {
          if (needsList) { await load(); needsList = false; }
          await client.subscribe(receive, { signal: controller.signal, afterRevision: revision.current });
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
          const timer = setTimeout(resolve, delay);
          controller.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
    })();
    return () => controller.abort();
  }, [client]);

  const control = useCallback((tabId: string, action: "take" | "hand") => {
    if (!client) return;
    setBusy(true);
    void (action === "take" ? client.takeControl(tabId) : client.handBack(tabId))
      .then((event) => {
        revision.current = Math.max(revision.current, event.revision);
        setTabs((current) => apply(current, event));
      })
      .catch((error: unknown) => {
        // The feed carries the real state; a refused transition (control_conflict) changes nothing here.
        console.warn("[browser] Agent tab control failed:", error instanceof BrowserAgentTabsError ? error.code : error instanceof Error ? error.name : "UnknownError");
      })
      .finally(() => setBusy(false));
  }, [client]);

  return {
    tabs,
    busy,
    takeControl: useCallback((tabId: string) => control(tabId, "take"), [control]),
    handBack: useCallback((tabId: string) => control(tabId, "hand"), [control]),
  };
}
