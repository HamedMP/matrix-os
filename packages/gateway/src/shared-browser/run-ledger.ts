import type { SharedBrowserAction } from "@matrix-os/contracts";
import type { BrowserRunLifecycle } from "../browser-runs/run-lifecycle.js";
import type { SharedBrowserBinding } from "./broker.js";

/**
 * Where the shared Chrome broker records agent runs (section 84 browser-use): start, each step, finish.
 * Best-effort: the broker logs a failure and carries on; the ledger never decides what an agent may do.
 */
export interface SharedBrowserRunLedger {
  /** Opens a ledger run for this chat run; null when the owner database is unavailable. */
  start(binding: SharedBrowserBinding): Promise<string | null>;
  step(ledgerRunId: string, action: SharedBrowserAction, outcome: { success: boolean; durationMs: number }): Promise<void>;
  finish(ledgerRunId: string, outcome: { ok: true } | { failed: string }): Promise<void>;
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
    async start(binding) {
      const runs = await lifecycle();
      if (!runs) return null;
      const run = await runs.startRun({
        computerId: computer.id,
        computerName: computer.name,
        actor: { kind: "chat_agent", chatId: binding.chatId, turnId: binding.runId, harness: HARNESS[binding.harness] },
        actorLabel: HARNESS[binding.harness],
        title: "Browsing",
        interactive: true,
      });
      return run.runId;
    },
    async step(ledgerRunId, action, outcome) {
      const runs = await lifecycle();
      if (!runs) return;
      await runs.appendStep(ledgerRunId, {
        verb: action.action.slice(0, 32),
        targetLabel: targetLabel(action),
        state: outcome.success ? "done" : "failed",
        riskClass: null,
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
