import type { SharedBrowserAction } from "@matrix-os/contracts";
import type { BrowserRiskClass } from "@matrix-os/contracts/browser-runs";
import type { BrowserRunLifecycle, DecisionOutcome, GateVerdict } from "../browser-runs/run-lifecycle.js";
import { BrowserRunsError, type RiskyStepInput } from "../browser-runs/store.js";
import type { SharedBrowserBinding } from "./broker.js";

/**
 * Where the shared Chrome broker records agent runs (section 84 browser-use): start, each step, finish.
 * Best-effort: the broker logs a failure and carries on; the ledger never decides what an agent may do.
 */
export interface SharedBrowserRunLedger {
  /** The computer's name, for the agent-facing access messages. */
  computerName: string;
  /** Opens a ledger run for this chat run; null when the owner database is unavailable. Throws `BrowserRunAccessDenied` when agents are denied. */
  start(binding: SharedBrowserBinding): Promise<string | null>;
  /** Waits (bounded) while the run is in first use or queued (section 84 answers §1). */
  awaitBrowsing(ledgerRunId: string, signal: AbortSignal): Promise<"browsing" | "pending" | "stopped">;
  /** Section 84 answers §3: the run's risky-step gate and the bounded wait for the owner's answer. */
  gate(ledgerRunId: string, input: RiskyStepInput): Promise<GateVerdict>;
  awaitDecision(ledgerRunId: string, approvalId: string, signal: AbortSignal): Promise<DecisionOutcome>;
  step(ledgerRunId: string, action: SharedBrowserAction, outcome: { success: boolean; durationMs: number; riskClass?: BrowserRiskClass | null }): Promise<void>;
  finish(ledgerRunId: string, outcome: { ok: true } | { failed: string }): Promise<void>;
}

/** The owner denied agents on this computer (`startRun` refused with `no_access`). */
export class BrowserRunAccessDenied extends Error {
  constructor() { super("no_access"); this.name = "BrowserRunAccessDenied"; }
}

const HARNESS = { pi: "pi", openclaw: "openclaw", hermes: "hermes", codex: "codex", claude_code: "claude" } as const;

/** A safe label for a step: the page's origin and path, or the element reference. Never typed text or values. */
function targetLabel(action: SharedBrowserAction): string {
  switch (action.action) {
    case "navigate":
    case "tab_new": {
      if (!action.url) return "new tab";
      try {
        const url = new URL(action.url);
        return `${url.host}${url.pathname}`.slice(0, 200);
      } catch {
        // Not a URL (the driver will refuse it); record no address.
        return "address";
      }
    }
    case "click":
    case "type":
    case "select":
    case "wait":
    case "download":
      return `element ${action.ref}`.slice(0, 200);
    case "snapshot":
      return "page";
    default:
      return action.action;
  }
}

/** The broker's ledger over `BrowserRunLifecycle` (from `registerBrowserRunOperations().lifecycle()`). */
export function browserRunLedger(
  lifecycle: () => Promise<BrowserRunLifecycle | null>,
  computer: { id: string; name: string },
): SharedBrowserRunLedger {
  return {
    computerName: computer.name,
    async awaitBrowsing(ledgerRunId, signal) {
      const runs = await lifecycle();
      if (!runs) throw new Error("ledger_unavailable");
      return (await runs.awaitBrowsing(ledgerRunId, { signal })).kind;
    },
    async gate(ledgerRunId, input) {
      const runs = await lifecycle();
      if (!runs) throw new Error("ledger_unavailable");
      return runs.gateRiskyStep(ledgerRunId, input);
    },
    async awaitDecision(ledgerRunId, approvalId, signal) {
      const runs = await lifecycle();
      if (!runs) throw new Error("ledger_unavailable");
      return runs.awaitDecision(ledgerRunId, approvalId, { signal });
    },
    async start(binding) {
      const runs = await lifecycle();
      if (!runs) return null;
      try {
        const run = await runs.startRun({
          computerId: computer.id,
          computerName: computer.name,
          actor: { kind: "chat_agent", chatId: binding.chatId, turnId: binding.runId, harness: HARNESS[binding.harness] },
          actorLabel: HARNESS[binding.harness],
          title: "Browsing",
          interactive: true,
        });
        return run.runId;
      } catch (error) {
        if (error instanceof BrowserRunsError && error.code === "no_access") throw new BrowserRunAccessDenied();
        throw error;
      }
    },
    async step(ledgerRunId, action, outcome) {
      const runs = await lifecycle();
      if (!runs) return;
      await runs.appendStep(ledgerRunId, {
        verb: action.action.slice(0, 32),
        targetLabel: targetLabel(action),
        state: outcome.success ? "done" : "failed",
        riskClass: outcome.riskClass ?? null,
        durationMs: Math.max(0, Math.round(outcome.durationMs)),
      });
    },
    async finish(ledgerRunId, outcome) {
      const runs = await lifecycle();
      if (!runs) return;
      await runs.finish(ledgerRunId, "ok" in outcome ? { result: { summary: "Finished", url: null } } : { failed: outcome.failed });
    },
  };
}
