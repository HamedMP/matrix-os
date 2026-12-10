import { resolveTerminalAgentStatus, type TerminalAgentStatus } from "@matrix-os/contracts/terminal-agent-status";
import type { LocalTerminalFact } from "../../../../shared/local-terminals";

/**
 * A This computer or SSH terminal's status through the one resolver (spec 2772
 * agent-status.md): herdr-core's 7501 report, turn and seen turn, and the
 * program in front. `observedAtMs` is when the facts stream last spoke.
 */
export function localFactAgentStatus(fact: LocalTerminalFact, options: { nowMs: number; observedAtMs: number | null }): TerminalAgentStatus {
  return resolveTerminalAgentStatus({
    report: fact.status ? { state: fact.status, app: fact.agent ?? null, msg: fact.statusMessage ?? null, atMs: fact.statusAt } : null,
    foreground: fact.program ? { name: fact.program, cwd: fact.folder ?? null } : null,
    cwd: fact.folder ?? null,
    turn: fact.turn,
    seenTurn: fact.seenTurn,
    finished: fact.finished,
    finishedSeen: fact.finishedSeen ?? false,
    finishedAtMs: fact.finished ? fact.statusAt : null,
    agentLabel: fact.agent ?? null,
    observedAtMs: options.observedAtMs,
  }, { nowMs: options.nowMs });
}
