import { useState } from "react";
import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserDecision, BrowserRun } from "@matrix-os/contracts/browser-runs";
import type { RunCardAction } from "./run-copy.js";

export interface RunActions {
  busyRunId: string | null;
  /** Safe copy for the last failed write, or null. */
  error: string | null;
  run(action: RunCardAction, run: BrowserRun): void;
  decide(run: BrowserRun, decision: BrowserDecision): void;
}

/**
 * Writes for one surface. Local state is replaced only after the server confirms; a failed write keeps
 * what is on screen and says so (quality bar §3). Navigation actions go to `onNavigate`.
 */
export function useRunActions(client: BrowserRunsClient, onChanged: () => void, onNavigate: (action: RunCardAction, run: BrowserRun) => void): RunActions {
  const [busyRunId, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const perform = (run: BrowserRun, write: () => Promise<unknown>) => {
    setBusy(run.runId);
    setError(null);
    write().then(
      () => onChanged(),
      (cause: unknown) => {
        console.warn("[browser-runs] write failed", cause instanceof Error ? cause.name : "UnknownError");
        setError("That didn't go through. Nothing changed.");
        onChanged();
      },
    ).finally(() => setBusy(null));
  };

  return {
    busyRunId,
    error,
    run(action, run) {
      const control = { runId: run.runId, baseRevision: run.revision };
      switch (action) {
        case "stop": perform(run, () => client.stop(control)); return;
        case "take_control": perform(run, () => client.takeControl(control)); return;
        case "hand_back": perform(run, () => client.handBack(control)); return;
        case "allow":
        case "not_now":
          perform(run, () => client.agentAccess.get({ computerId: run.computerId }).then((access) => client.agentAccess.set({
            computerId: run.computerId, state: action === "allow" ? "allowed" : "denied", mode: access.mode, baseRevision: access.revision,
          })));
          return;
        default: onNavigate(action, run);
      }
    },
    decide(run, decision) {
      if (!run.approval) return;
      perform(run, () => client.decide({ runId: run.runId, approvalId: run.approval!.approvalId, decision, via: "studio" }));
    },
  };
}
