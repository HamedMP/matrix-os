import { HarnessLimitSignalSchema, type HarnessLimitSignal } from "@matrix-os/contracts/ai-accounts";
import type { CanonicalChatRun } from "@matrix-os/contracts";
import type { AccountSwitchPort, AutomaticSwitchExecutor } from "../ai-accounts/switch-events.js";
import { chatLimitEventId, chatSessionRef, type ChatSwitchSourceRun } from "./account-switch-run.js";
import type { ChatAccountLimit } from "./provider-adapter.js";
import type { ChatOwner } from "./records.js";
import { poolHarnessForDriver } from "./run-account-proof.js";

/** A Chat run that has finished, failed, at a harness-attested account limit. */
export interface ChatAccountLimitStop {
  owner: ChatOwner;
  run: CanonicalChatRun;
  limit: ChatAccountLimit;
  /** When the run's terminal outcome was committed. */
  observedAt: string;
}

/** The orchestrator's only hook: called after the failed outcome is durable, never mid-turn. */
export interface ChatAccountLimitSink {
  runStopped(stop: ChatAccountLimitStop): void;
}

/** Bounds concurrent deliveries; a limit storm drops (and logs) the excess instead of queueing without end. */
export const MAX_LIMIT_DELIVERIES_IN_FLIGHT = 16;

export interface ChatAccountLimitProducer extends ChatAccountLimitSink {
  /** Resolves once every delivery started so far has settled (tests, shutdown). */
  settled(): Promise<void>;
}

/**
 * Turns a limit stop into WS-15's HarnessLimitSignal (contract agreed 2026-12-10):
 * sessionRef `chat:<chatId>/<runId>`, harness from the run's driver, member from the
 * account recorded at admission, a limit event id stable across retries of one failure,
 * and the run's model. A run with no proven account still reports the pause, with no
 * executor, so the pool records it but can never act on a guessed account.
 */
export function createChatAccountLimitProducer(deps: {
  port: () => Pick<AccountSwitchPort, "onLimitSignal" | "findPoolMember"> | null;
  readRun(owner: ChatOwner, chatId: string, runId: string): Promise<ChatSwitchSourceRun | null>;
  /** Owner-bound continuation for a run on a proven account; absent reports pauses only. */
  executorFor?(owner: ChatOwner, source: ChatSwitchSourceRun): AutomaticSwitchExecutor | undefined;
}): ChatAccountLimitProducer {
  const inFlight = new Map<string, Promise<void>>();

  async function deliver(stop: ChatAccountLimitStop, harness: HarnessLimitSignal["harness"]): Promise<void> {
    const source = await deps.readRun(stop.owner, stop.run.chatId, stop.run.id);
    if (!source || source.status !== "failed") return;
    const port = deps.port();
    if (!port) {
      console.warn("[chat/account-limit] Account switcher unavailable; limit not reported", { harness });
      return;
    }
    const memberId = source.accountRef ? await port.findPoolMember(harness, source.accountRef) : null;
    const signal = HarnessLimitSignalSchema.parse({
      sessionRef: chatSessionRef(source.chatId, source.runId),
      harness,
      memberId,
      limitEventId: chatLimitEventId(source.runId, stop.limit.window),
      window: stop.limit.window,
      resetsAt: stop.limit.resetsAt,
      // The pool's model field is bounded; a longer exact id can only be refused by the executor, never misused.
      model: source.selection.model.slice(0, 64),
      observedAt: new Date(stop.observedAt).toISOString(),
    });
    const execute = source.accountRef ? deps.executorFor?.(stop.owner, source) : undefined;
    await port.onLimitSignal(signal, execute);
  }

  return {
    runStopped(stop) {
      // Pools are per personal owner; shared/organization runs have no owner pool to switch.
      const harness = poolHarnessForDriver(stop.run.driverKind);
      if (stop.owner.type !== "personal" || !harness || inFlight.has(stop.run.id)) return;
      if (inFlight.size >= MAX_LIMIT_DELIVERIES_IN_FLIGHT) {
        console.warn("[chat/account-limit] Limit delivery capacity reached; dropping one report", { harness });
        return;
      }
      const delivery = deliver(stop, harness).catch((error: unknown) => {
        // Pool and store errors can name tables or accounts: log the kind only.
        console.warn("[chat/account-limit] Limit report failed", error instanceof Error ? error.name : "UnknownError");
      }).finally(() => { inFlight.delete(stop.run.id); });
      inFlight.set(stop.run.id, delivery);
    },
    async settled() {
      while (inFlight.size > 0) await Promise.allSettled([...inFlight.values()]);
    },
  };
}
