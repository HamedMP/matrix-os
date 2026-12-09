"use client";

import { useEffect, useState } from "react";
import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { useRunActions } from "../browser-runs/use-run-actions";
import type { ControlBarProps } from "../browser-runs/ControlBar";

/** Runs that hold a window on their computer; queued, first-use and finished runs don't drive a tab. */
const HOLDS_WINDOW = new Set<BrowserRun["state"]>(["browsing", "waiting_approval", "handoff", "owner_control"]);
const LIST_LIMIT = 100;
/** Stands in for useRunActions while no host has bound a client; runFor returns null then, so it is never called. */
const UNBOUND = new Proxy({}, { get: () => () => Promise.reject(new Error("unbound")) }) as BrowserRunsClient;

export interface BrowserTabRuns {
  /**
   * The run driving this computer's window, with the client and the ControlBar's action handler. `null`
   * means "this gateway's computer" on a single-computer host (Web), whose runs all belong to it.
   */
  runFor(computerId: string | null):{ run: BrowserRun; client: BrowserRunsClient; onAction: NonNullable<ControlBarProps["onAction"]> } | null;
}

/**
 * Section 84 host wiring for the Browser: polls the bound browser-runs client (every `refreshMs`, once when
 * 0) and routes the ControlBar's actions through section 84's `useRunActions`. A failed list shows no run.
 */
export function useBrowserTabRuns(client: BrowserRunsClient | null, refreshMs = 2000): BrowserTabRuns {
  const [runs, setRuns] = useState<{ client: BrowserRunsClient | null; runs: readonly BrowserRun[] }>({ client: null, runs: [] });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!client) return;
    const controller = new AbortController();
    const load = () => {
      void client.list({ limit: LIST_LIMIT }, { signal: controller.signal }).then(
        (response) => { if (!controller.signal.aborted) setRuns({ client, runs: response.runs.filter((run) => HOLDS_WINDOW.has(run.state)) }); },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          console.warn("[browser] Browser runs didn't load:", error instanceof Error ? error.name : "UnknownError");
          setRuns({ client, runs: [] });
        },
      );
    };
    load();
    const timer = refreshMs > 0 ? setInterval(load, refreshMs) : undefined;
    return () => { controller.abort(); if (timer) clearInterval(timer); };
  }, [client, refreshMs, revision]);
  const actions = useRunActions(client ?? UNBOUND, () => setRevision((value) => value + 1), () => {});
  return {
    runFor(computerId) {
      // Runs belong to the client that listed them; a changed or missing binding shows none.
      if (!client || runs.client !== client) return null;
      const run = runs.runs.find((candidate) => computerId === null || candidate.computerId === computerId);
      return run ? { run, client, onAction: (action, target) => actions.run(action, target) } : null;
    },
  };
}
