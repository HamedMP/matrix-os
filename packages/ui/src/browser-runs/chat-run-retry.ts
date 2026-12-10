import type { CanonicalChatDetailResponse, CanonicalChatRun, CanonicalChatRunAdmissionResponse } from "@matrix-os/contracts";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";

export interface BrowserRetryTarget {
  chatId: string;
  turnId: string;
  runId: string;
  busy: boolean;
}

export interface ChatBrowserRetry {
  target: BrowserRetryTarget;
  start(turnId: string): Promise<boolean | CanonicalChatRunAdmissionResponse | null>;
}

type RetryDetail = Pick<CanonicalChatDetailResponse, "record" | "messages" | "turns" | "runs">;

/** Project the latest retryable attempt from this host's already scoped Chat detail. */
export function browserRetryTarget(detail: RetryDetail | null | undefined): BrowserRetryTarget | undefined {
  const record = detail?.record;
  const turn = detail?.turns.at(-1);
  const tail = detail?.messages.at(-1);
  if (!detail || !record || !turn || record.chat.lifecycle !== "active"
    || record.chat.ownerScope.type !== "personal" || record.chat.collaboration) return undefined;
  // Rewind hides a suffix while messageCount still tracks the highest allocated sequence.
  // Require a visible tail on this turn before offering a retry that canonical admission may refuse.
  if (!tail || tail.seq !== record.chat.messageCount || tail.turnId !== turn.id) return undefined;

  const latest = detail.runs.reduce<CanonicalChatRun | undefined>((attempt, run) => {
    if (run.turnId !== turn.id || (attempt && attempt.attempt >= run.attempt)) return attempt;
    return run;
  }, undefined);
  // Reflect the canonical admission checks for cases the detail can already identify.
  if (!latest || latest.attempt >= 100 || latest.context?.projectSetupDraft
    || (latest.driverKind === "matrix_bot" && turn.clientRequestId.startsWith("req_routine_"))) return undefined;

  return {
    chatId: record.chat.id,
    turnId: turn.id,
    runId: latest.id,
    busy: Boolean(record.activeRun),
  };
}

/** The shared browser ledger historically stored the canonical run ID in actor.turnId. */
export function resolveBrowserRetryTurn(run: BrowserRun, target?: BrowserRetryTarget): string | undefined {
  if (!target || (run.state !== "failed" && run.state !== "expired")) return undefined;
  const actor = run.actor;
  if (actor.kind !== "chat_agent" || actor.chatId !== target.chatId) return undefined;
  if (actor.turnId === target.runId) return target.turnId;
  return undefined;
}
