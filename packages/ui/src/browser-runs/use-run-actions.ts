import { useRef, useState } from "react";
import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserDecision, BrowserRun } from "@matrix-os/contracts/browser-runs";
import type { RunCardAction } from "./run-copy.js";

export interface RunActions {
  /** The run whose write started last, or null (kept for hosts that read one id). */
  busyRunId: string | null;
  /** Whether a write for this run is in flight; each run has its own guard. */
  isBusy(runId: string): boolean;
  /** Safe copy for the last failed write, or null. */
  error: string | null;
  run(action: RunCardAction, run: BrowserRun): void;
  /** Answers the approval the owner saw: `approvalId` is the one on screen, never re-read later. */
  decide(run: BrowserRun, decision: BrowserDecision): void;
}

export interface RunActionsOptions {
  /** After Take control succeeds: open the window the run drives (see `BrowserRunNavigation`). */
  openRunWindow?: (run: BrowserRun) => void;
}

export const CHANGED_REQUEST_COPY = "This request changed. Check it again.";
export const WRITE_FAILED_COPY = "That didn't go through. Nothing changed.";

/** A revision or approval that moved on under the owner: the screen was out of date, not the write lost. */
function isStale(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  const code = (cause as { code?: unknown }).code;
  return code === "conflict" || cause.name === "BrowserRunsFixtureConflict" || cause.message === "stale_approval" || cause.message === "conflict";
}

/**
 * Writes for one surface. Local state is replaced only after the server confirms; a failed write keeps
 * what is on screen and says so (quality bar §3). One write per run at a time (other runs stay free): the
 * guard is a ref, so a held ⌘↵ or a double click can't send a second decision before React re-renders.
 */
export function useRunActions(
  client: BrowserRunsClient, onChanged: () => void, onNavigate: (action: RunCardAction, run: BrowserRun) => void, options: RunActionsOptions = {},
): RunActions {
  const [busy, setBusy] = useState<readonly string[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Runs with a write in flight. Bounded by the runs on screen (lists are capped at 100).
  const inFlight = useRef(new Set<string>());

  const perform = (run: BrowserRun, write: () => Promise<unknown>, after?: () => void) => {
    if (inFlight.current.has(run.runId)) return;
    inFlight.current.add(run.runId);
    setBusy((current) => [...current, run.runId]);
    setError(null);
    write().then(
      () => {
        after?.();
        onChanged();
      },
      (cause: unknown) => {
        console.warn("[browser-runs] write failed", cause instanceof Error ? cause.name : "UnknownError");
        setError(isStale(cause) ? CHANGED_REQUEST_COPY : WRITE_FAILED_COPY);
        onChanged();
      },
    ).finally(() => {
      inFlight.current.delete(run.runId);
      setBusy((current) => current.filter((id) => id !== run.runId));
    });
  };

  const decide = (run: BrowserRun, decision: BrowserDecision) => {
    const approvalId = run.approval?.approvalId;
    if (!approvalId) return;
    perform(run, () => client.decide({ runId: run.runId, approvalId, decision, via: "studio" }));
  };

  return {
    busyRunId: busy.at(-1) ?? null,
    isBusy: (runId) => busy.includes(runId),
    error,
    run(action, run) {
      const control = { runId: run.runId, baseRevision: run.revision };
      switch (action) {
        case "stop": perform(run, () => client.stop(control)); return;
        case "take_control": {
          // Without a window to act in, Take control would only pause the agent: hosts hide it instead.
          const open = options.openRunWindow;
          if (!open) return;
          perform(run, () => client.takeControl(control), () => open(run));
          return;
        }
        case "open_window": options.openRunWindow?.(run); return;
        case "hand_back": perform(run, () => client.handBack(control)); return;
        case "skip": decide(run, "not_now"); return;
        case "allow":
        case "not_now":
          perform(run, () => client.agentAccess.get({ computerId: run.computerId }).then((access) => client.agentAccess.set({
            computerId: run.computerId, state: action === "allow" ? "allowed" : "denied", mode: access.mode, baseRevision: access.revision,
          })));
          return;
        default: onNavigate(action, run);
      }
    },
    decide,
  };
}
