import { resolveTerminalAgentStatus, type TerminalAgentStatus } from "@matrix-os/contracts/terminal-agent-status";
import type { TerminalTabFacts } from "./attention.js";

/**
 * A gateway terminal's status through the one resolver (spec 2772
 * agent-status.md), with the caller's clock. A gateway that predates agent
 * facts still gets its status word and message read as the program's report.
 */
export function tabAgentStatus(tab: TerminalTabFacts, options: { nowMs: number }): TerminalAgentStatus {
  const facts = tab.agentFacts;
  const legacyAt = tab.statusAt ? Date.parse(tab.statusAt) : Number.NaN;
  const legacyReport = tab.agentStatus
    ? { state: tab.agentStatus, msg: tab.statusMessage ?? null, atMs: Number.isFinite(legacyAt) ? legacyAt : null }
    : null;
  return resolveTerminalAgentStatus({
    ...facts,
    report: facts ? facts.report ?? null : legacyReport,
    cwd: tab.cwd || null,
    finished: tab.state === "finished",
    exitCode: tab.exitCode ?? null,
    observedAtMs: facts?.observedAtMs ?? null,
  }, options);
}
