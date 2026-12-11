import { identifyAgent, resolveTerminalAgentStatus, type TerminalAgentStatus } from "@matrix-os/contracts/terminal-agent-status";
import type { LocalTerminalFact } from "../../../../shared/local-terminals";

/** An explicit native foreground observation wins over a remembered agent label. */
export function localForegroundAgent(fact: LocalTerminalFact): string | null | undefined {
  if (fact.foreground === null) return null;
  return fact.foreground ? identifyAgent(fact.foreground.agent) ?? identifyAgent(fact.foreground.name) : undefined;
}

/**
 * A This computer or SSH terminal's status through the one resolver (spec 2772
 * agent-status.md): herdr-core's 7501 report, turn and seen turn, and the
 * program in front. `observedAtMs` is when the facts stream last spoke.
 */
export function localFactAgentStatus(fact: LocalTerminalFact, options: { nowMs: number; observedAtMs: number | null }): TerminalAgentStatus {
  return resolveTerminalAgentStatus({
    report: fact.status ? { state: fact.status, app: fact.agent ?? null, msg: fact.statusMessage ?? null, atMs: fact.statusAt } : null,
    foreground: fact.foreground === null ? null : fact.foreground ?? (fact.program ? { name: fact.program, cwd: fact.folder ?? null } : null),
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
