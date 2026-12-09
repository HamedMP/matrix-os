import type { BotRoutine, BotRoutineFire, BotRoutinesRepository } from "./repositories/routines.js";
import { nextBotRoutineFire } from "./routine-schedule.js";
import { routineOutcomeDiagnostic } from "./routine-outcome-diagnostic.js";
export type RoutineRunResult = {
  status: "completed" | "failed" | "cancelled" | "uncertain" | "capacity_before_dispatch" | "accepted";
};
/** One bounded pass, one existing task executor. No outbound notification loop or new grants. */
export function createBotRoutineScheduler(deps: {
  repository: Pick<BotRoutinesRepository, "due" | "claim" | "pending" | "get" | "dispatch" | "finish" | "defer" | "recover">;
  authorize(routine: BotRoutine): Promise<boolean>;
  run(routine: BotRoutine, fire: BotRoutineFire, signal: AbortSignal): Promise<RoutineRunResult>;
  /**
   * Whether the routine's bot is held by its owner: a paused rabbit (FR-35), or a rabbit outside the working hours
   * its owner set. The broker refuses every model and tool call of a paused bot, so starting its run would only
   * spend the occurrence on a failed run, and a rabbit's routines do not start outside its hours. A held routine
   * is not claimed and a held fire is not dispatched or settled: the occurrence stays as it is and runs once after
   * resume, at the first pass that finds the bot unpaused. Only that one occurrence is caught up, because claiming
   * moves the routine to its next future time. It is read before the claim, before authorization, and right before
   * the fire leaves `claimed`.
   *
   * These reads keep a held routine from being claimed or authorized for nothing; they do not decide. The repository
   * decides inside its own statements: `due` and `pending` leave a paused bot's rows out before their page limit, so
   * held rows never crowd another owner's work out of a pass, and `dispatch` reads the pause again under a lock
   * inside its transaction, so a pause that commits after the last read here still holds the occurrence.
   */
  paused?(ownerId: string, botId: string): Promise<boolean>;
  now?: () => Date;
}) {
  const now = () => (deps.now?.() ?? new Date()).toISOString();
  let starting: Promise<void> | undefined,
    active: Promise<void> | undefined,
    timer: ReturnType<typeof setInterval> | undefined,
    stopped = false;
  const lifetime = new AbortController();
  /** Pause state that cannot be read holds the routine: nothing is lost, and the next pass reads it again. */
  async function held(ownerId: string, botId: string): Promise<boolean> {
    if (!deps.paused) return false;
    try {
      return await deps.paused(ownerId, botId);
    } catch (error: unknown) {
      console.warn("[bots] routine pause state unavailable", error instanceof Error ? error.name : "UnknownError");
      return true;
    }
  }
  async function pass() {
    const at = now();
    // A previous process can leave a still-live lease at startup; reconcile it after expiry too.
    await deps.repository.recover({
      before: at,
      now: at
    });
    if (stopped) return;
    for (const r of await deps.repository.due(now())) {
      if (stopped) break;
      // Left due, not skipped: the occurrence is still there after resume.
      if (await held(r.ownerId, r.botId)) continue;
      if (stopped) break;
      const claimAt = now();
      try {
        await deps.repository.claim({
          ownerId: r.ownerId,
          routineId: r.routineId,
          scheduledFor: r.nextFireAt!,
          nextFireAt: nextBotRoutineFire(r.proposal.schedule, claimAt),
          now: claimAt
        });
      } catch (error: unknown) {
        console.warn("[bots] routine claim unavailable", error instanceof Error ? error.name : "UnknownError");
      }
    }
    if (stopped) return;
    for (const fire of await deps.repository.pending(now())) {
      if (stopped) break;
      const r = await deps.repository.get(fire.ownerId, fire.routineId);
      if (stopped) return;
      if (!r || r.status !== "active") {
        await deps.repository.finish({
          ownerId: fire.ownerId,
          fireId: fire.fireId,
          status: "cancelled",
          expectedStatus: "claimed",
          now: now()
        });
        continue;
      }
      // Paused after this occurrence was claimed: the fire stays claimed and is dispatched after resume. Read here
      // so a held fire is not authorized again on every pass.
      if (await held(r.ownerId, r.botId)) continue;
      if (stopped) return;
      let authorized = false;
      try {
        authorized = await deps.authorize(r);
      } catch (error: unknown) {
        console.warn("[bots] routine authorization unavailable", error instanceof Error ? error.name : "UnknownError");
      }
      if (stopped) return;
      // Authorization can take a while and the owner may pause meanwhile, so the pause is read again before the
      // refusal below is recorded. A fire held here is authorized again after resume. The dispatch does not rely on
      // this read: it reads the pause once more inside its own transaction and returns nothing for a paused bot.
      if (await held(r.ownerId, r.botId)) continue;
      if (stopped) return;
      if (!authorized) {
        await deps.repository.finish({
          ownerId: fire.ownerId,
          fireId: fire.fireId,
          status: "failed",
          failureCode: "background_not_authorized",
          expectedStatus: "claimed",
          now: now()
        });
        continue;
      }
      const dispatched = await deps.repository.dispatch({
        ownerId: fire.ownerId,
        fireId: fire.fireId,
        now: now()
      });
      if (stopped) return;
      if (!dispatched) continue;
      let result: RoutineRunResult;
      try {
        result = await deps.run(r, dispatched, lifetime.signal);
      } catch (error: unknown) {
        console.warn("[bots] routine outcome unavailable", routineOutcomeDiagnostic(error));
        result = {
          status: "uncertain"
        };
      }
      if (stopped) return;
      if (result.status === "accepted") continue;
      if (result.status === "capacity_before_dispatch" && dispatched.attempts < 3) {
        await deps.repository.defer({
          ownerId: fire.ownerId,
          fireId: fire.fireId,
          retryAfter: new Date(Date.parse(now()) + 30_000 * dispatched.attempts).toISOString(),
          now: now()
        });
      } else await deps.repository.finish({
        ownerId: fire.ownerId,
        fireId: fire.fireId,
        status: result.status === "capacity_before_dispatch" ? "failed" : result.status,
        ...(result.status === "capacity_before_dispatch" ? {
          failureCode: "capacity_exhausted"
        } : result.status === "uncertain" ? {
          failureCode: "outcome_unknown"
        } : {}),
        now: now()
      });
    }
  }
  function tick(): Promise<void> {
    if (stopped || active) return Promise.resolve();
    active = pass().finally(() => {
      active = undefined;
    });
    return active;
  }
  return {
    tick,
    start(): Promise<void> {
      if (stopped || timer) return Promise.resolve();
      starting ??= (async () => {
        const at = now();
        await deps.repository.recover({
          before: at,
          now: at
        });
        if (stopped) return;
        timer = setInterval(() => {
          void tick().catch(error => console.warn("[bots] routine pass unavailable", error instanceof Error ? error.name : "UnknownError"));
        }, 15_000);
        timer.unref();
      })().finally(() => {
        starting = undefined;
      });
      return starting;
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = undefined;
      lifetime.abort();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const drained = Promise.allSettled([starting, active]).then(results => {
        for (const result of results) if (result.status === "rejected") console.warn("[bots] routine shutdown work failed", result.reason instanceof Error ? result.reason.name : "UnknownError");
        return true;
      });
      try {
        const settled = await Promise.race([drained, new Promise<boolean>(done => { timeout = setTimeout(() => done(false), 10000); })]);
        // Admission may already have committed: retain its durable request/lease.
        if (!settled) console.warn("[bots] routine shutdown drain timed out; durable work retained");
      } finally { clearTimeout(timeout); }
    }
  };
}
