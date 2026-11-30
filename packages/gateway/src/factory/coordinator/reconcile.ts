/**
 * Always listening (spec 2730): board change signals schedule a reconcile soon
 * (debounced), and a tick runs every `listen.reconcileSeconds` (the smallest of
 * the served factories, 10 s to 5 min). Each tick: expire questions, re-probe
 * employees still provisioning, reconcile active runs with their cards and budgets, resend undelivered answers, repair idle runs, resend due
 * dispatch retries, dispatch queued stages, then claim eligible cards. Ship gates are polled every 2 minutes.
 * Ticks never overlap; employee probes run beside them (one batch at a time) so a slow wake never delays run checks.
 */
import type { RunRow } from "../store/repository.js";
import { redeliverAnswers, repostQuestions } from "./answers.js";
import type { CoordinatorContext } from "./context.js";
import type { FactoryEngine } from "./engine.js";
import { factoryErrorCopy } from "@matrix-os/contracts/factory";
import { cancelActiveStage, isActiveRun, isActiveStage, note, patchRun } from "./run-ops.js";
import { SHIP_POLL_MS } from "./ship.js";
import { repairIdleRun } from "./startup.js";
import type { FactoryBoardEvents } from "./types.js";

const DEFAULT_TICK_MS = 30_000;
const MIN_TICK_MS = 10_000;
const MAX_TICK_MS = 300_000;
const SIGNAL_DEBOUNCE_MS = 500;
const PRUNE_EVERY_TICKS = 120;
const REPAIR_GRACE_MS = 30_000;

export interface ReconcilerDeps {
  ctx: CoordinatorContext;
  engine: FactoryEngine;
  automation: { reconcileRun(run: RunRow): Promise<unknown> };
  claims: { claimEligible(): Promise<RunRow[]>; servedFactories(): Promise<Array<{ definition: { listen: { reconcileSeconds: number } } }>> };
  ship: { pollAll(): Promise<void> };
  boardEvents?: FactoryBoardEvents;
  /** Ask remote employees still provisioning for their status again (their computer may have been unreachable at hire). */
  probeProvisioning?: () => Promise<void>;
}

export function createFactoryReconciler(deps: ReconcilerDeps) {
  const { ctx, engine } = deps;
  let tickTimer: ReturnType<typeof setTimeout> | null = null;
  let shipTimer: ReturnType<typeof setInterval> | null = null;
  let signalTimer: ReturnType<typeof setTimeout> | null = null;
  let subscription: { dispose(): void } | null = null;
  let running: Promise<void> | null = null;
  let probing: Promise<void> | null = null;
  let again = false;
  let stopped = true;
  let ticks = 0;

  /**
   * Expired questions (72 h) stop the waiting stage and park the run for a
   * person: `/retry` continues. A question only times out its own stage: one
   * left over from a cancelled stage (a /pause, then /resume) never touches the
   * stage that replaced it, and a paused run stays paused.
   */
  async function expireQuestions(): Promise<void> {
    for (const question of await ctx.store.expireQuestions()) {
      await ctx.runLock(question.run_id, async () => {
        const run = await ctx.store.getRun(question.run_id);
        if (!run || !isActiveRun(run) || run.status === "paused") return;
        const active = await ctx.store.activeStageRunForRun(run.id);
        if (question.stage_run_id) {
          const owner = await ctx.store.getStageRun(question.stage_run_id);
          const ownerLive = owner ? isActiveStage(owner) : false;
          // A finished owner is a PR-limits approval: the run itself waits on it, unless another stage moved on.
          if (owner && !ownerLive && owner.status !== "finished") return;
          if (active && active.id !== question.stage_run_id) return;
        }
        await cancelActiveStage(ctx, run, "human_timeout");
        const parked = await patchRun(ctx, run.id, (row) => (isActiveRun(row) && row.status !== "paused" ? {
          patch: { status: "waiting_human", failureCode: "human_timeout" }, event: { type: "question.expired", data: { questionId: question.id } },
        } : null));
        if (parked) await note(ctx, parked, factoryErrorCopy("human_timeout"));
      });
    }
  }

  async function tickOnce(): Promise<void> {
    await expireQuestions();
    probing ??= deps.probeProvisioning?.().catch((error: unknown) => ctx.log("employee status probes failed", error)).finally(() => { probing = null; }) ?? null;
    for (const run of await ctx.store.listActiveRuns()) {
      try {
        await ctx.runLock(run.id, async () => {
          const fresh = await ctx.store.getRun(run.id);
          if (!fresh || !isActiveRun(fresh)) return;
          await deps.automation.reconcileRun(fresh);
          const current = await ctx.store.getRun(run.id);
          if (!current || !isActiveRun(current)) return;
          if (await engine.checkBudgets(current.id)) return;
          await repostQuestions(ctx, current);
          await redeliverAnswers(ctx, engine, current);
          await repairIdleRun(ctx, engine, current, REPAIR_GRACE_MS);
        });
      } catch (error) {
        ctx.log("run reconcile failed", error);
      }
    }
    await engine.retryDueDispatches();
    await engine.dispatchQueued();
    await deps.claims.claimEligible();
    ticks += 1;
    if (ticks % PRUNE_EVERY_TICKS === 0) await ctx.store.pruneTriggersSeen();
  }

  /** Run one tick now; a request during a tick runs one more after it. */
  function tick(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        try {
          await tickOnce();
        } catch (error) {
          ctx.log("reconcile tick failed", error);
        }
      } while (again && !stopped);
    })().finally(() => { running = null; });
    return running;
  }

  async function intervalMs(): Promise<number> {
    try {
      const factories = await deps.claims.servedFactories();
      if (factories.length === 0) return DEFAULT_TICK_MS;
      const seconds = Math.min(...factories.map((factory) => factory.definition.listen.reconcileSeconds));
      return Math.min(MAX_TICK_MS, Math.max(MIN_TICK_MS, seconds * 1000));
    } catch (error) {
      ctx.log("reconcile interval read failed", error);
      return DEFAULT_TICK_MS;
    }
  }

  function scheduleNext(): void {
    if (stopped) return;
    void intervalMs().then((ms) => {
      if (stopped) return;
      tickTimer = setTimeout(() => {
        void tick().finally(scheduleNext);
      }, ms);
      tickTimer.unref?.();
    });
  }

  function onSignal(): void {
    if (stopped || signalTimer) return;
    signalTimer = setTimeout(() => {
      signalTimer = null;
      void tick();
    }, SIGNAL_DEBOUNCE_MS);
    signalTimer.unref?.();
  }

  return {
    tick,
    onSignal,
    start(): void {
      if (!stopped) return;
      stopped = false;
      subscription = deps.boardEvents?.subscribe(() => onSignal()) ?? null;
      shipTimer = setInterval(() => {
        void deps.ship.pollAll().catch((error: unknown) => ctx.log("ship poll failed", error));
      }, SHIP_POLL_MS);
      shipTimer.unref?.();
      scheduleNext();
    },
    async stop(): Promise<void> {
      stopped = true;
      subscription?.dispose();
      subscription = null;
      if (tickTimer) clearTimeout(tickTimer);
      if (shipTimer) clearInterval(shipTimer);
      if (signalTimer) clearTimeout(signalTimer);
      tickTimer = null;
      shipTimer = null;
      signalTimer = null;
      await running; // a tick in flight may still start a probe batch, so wait for it first
      await probing;
    },
  };
}

export type FactoryReconciler = ReturnType<typeof createFactoryReconciler>;
