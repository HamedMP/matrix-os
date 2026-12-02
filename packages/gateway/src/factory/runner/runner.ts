/**
 * The factory runner on an employee computer (spec 2730 "Runner"): relay
 * handlers for the coordinator's messages, the local `matrix-factory` routes,
 * restart reconcile and the worktree sweep. One stage or respond step runs at
 * a time; a repeat dispatch of the same stage run is a no-op.
 */
import type { Hono } from "hono";
import {
  factoryErrorBody, type FactoryHarness, type FactoryRelayMessageOf,
} from "@matrix-os/contracts/factory";
import type { FactoryRepository } from "../store/repository.js";
import type { FactoryDeliverHandlers, FactoryRelay } from "../relay/types.js";
import type { FactoryGit } from "./git.js";
import type { FactoryGithubApi, FactoryGithubTokens } from "./github-api.js";
import { factoryHarnessesFor } from "./harness-support.js";
import { createFactoryInbox, type InboxMessage } from "./inbox.js";
import { createFactoryLocalRoutes } from "./local-routes.js";
import { createMessageLedger } from "./message-ledger.js";
import { createStageExecutor, readStageState } from "./stage-executor.js";
import { stageDirFor } from "./stage-inputs.js";
import { createActiveStages } from "./stage-runtime.js";
import type { FactoryTerminalPort } from "./terminal-port.js";
import type { FactoryUsageSource } from "./usage.js";

const WORKTREE_KEEP_MS = 7 * 86_400_000;
const SWEEP_EVERY_MS = 86_400_000;

export interface FactoryRunnerOptions {
  homePath: string;
  /** This computer's runtime slot. */
  slot: string;
  store: FactoryRepository;
  /** Sends events back to the coordinator (the dispatch's origin slot). */
  relay: FactoryRelay;
  terminal: FactoryTerminalPort;
  git: FactoryGit;
  github: FactoryGithubApi;
  tokens: FactoryGithubTokens;
  usage: FactoryUsageSource | null;
  /** `factory` on factory computers; full-auto agents run only there. */
  provisioningClass?: string;
  /** Development local test mode: interactive harness mode, never full-auto; claude and codex may run unverified. */
  localMode: boolean;
  supportedHarnesses?: readonly FactoryHarness[];
  /** Harness install and login state for `employee.status`. */
  harnessState?: () => Promise<Array<{ harness: FactoryHarness; installed: boolean; loggedIn: boolean }>>;
  now?: () => Date;
  monitorOptions?: { pollMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number };
  flushMs?: number;
  log?: (message: string, error?: unknown) => void;
}

export interface FactoryRunner {
  handlers(): FactoryDeliverHandlers;
  localRoutes(): Hono;
  /** Match unfinished stage runs to live tabs; reattach them or fail them `runner_restarted`. */
  reconcileOnStart(): Promise<{ reattached: number; failed: number }>;
  /** Remove worktrees of runs that ended more than 7 days ago. */
  sweepWorktrees(): Promise<number>;
  /** Resolves when every stage started so far has reported its terminal event (tests, shutdown). */
  idle(): Promise<void>;
  close(): Promise<void>;
}

export function createFactoryRunner(options: FactoryRunnerOptions): FactoryRunner {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message: string, error?: unknown) => console.warn(`[factory-runner] ${message}`, error instanceof Error ? error.name : ""));
  const inbox = createFactoryInbox({ store: options.store, relay: options.relay, now, log, ...(options.flushMs ? { flushMs: options.flushMs } : {}) });
  const ledger = createMessageLedger(options.homePath);
  const active = createActiveStages(ledger);
  const running = new Map<string, { message: InboxMessage; cwd: string | null; done: Promise<void> }>();
  const executor = createStageExecutor({
    homePath: options.homePath, inbox, terminal: options.terminal, active, git: options.git, github: options.github,
    tokens: options.tokens, usage: options.usage, localMode: options.localMode, now, log, closing: () => closed,
    supportedHarnesses: options.supportedHarnesses ?? factoryHarnessesFor({ localMode: options.localMode }),
    ...(options.provisioningClass ? { provisioningClass: options.provisioningClass } : {}),
    ...(options.monitorOptions ? { monitorOptions: options.monitorOptions } : {}),
  });
  let closed = false, admitting: { stageRunId: string; recorded: Promise<unknown> } | null = null;
  const sweepTimer = setInterval(() => { void sweepWorktrees(); }, SWEEP_EVERY_MS);
  sweepTimer.unref?.();

  function track(message: InboxMessage, work: () => Promise<void>, cwd: string | null = null): void {
    const done = work().catch((error: unknown) => { log("stage run ended with an error", error); }).finally(async () => {
      running.delete(message.stageRunId);
      // Its untyped messages were reported as it ended; a crash before this line only reports them once more.
      await ledger.clear(message.stageRunId).catch((error: unknown) => { log("message ledger clear failed", error); });
    });
    running.set(message.stageRunId, { message, cwd, done });
  }

  function cwdFor(message: InboxMessage): string | null {
    if (!message.repo) return null;
    return options.git.worktreePath(message.runId ?? `run_${message.stageRunId.slice(4)}`);
  }

  async function accept(message: InboxMessage, origin: { slot: string }) {
    if (closed) return { status: 503, body: factoryErrorBody("dispatch_unreachable") };
    if ([...running.keys()].find((id) => id !== message.stageRunId) ?? admitting) return { status: 409, body: factoryErrorBody("employee_busy") };
    const recorded = inbox.receive(message, origin).finally(() => { admitting = null; });
    admitting = { stageRunId: message.stageRunId, recorded }; // held before the first await: a second delivery cannot start beside this one
    const { fresh } = await recorded;
    // A repeat of the same stage run (lost reply, redelivery) changes nothing.
    if (!fresh) return { status: 200, body: { accepted: true, duplicate: true } };
    track(message, () => executor.execute(message), cwdFor(message));
    return { status: 202, body: { accepted: true, duplicate: false } };
  }

  async function cancel(message: FactoryRelayMessageOf<"stage.cancel">) {
    if (admitting?.stageRunId === message.stageRunId) await Promise.allSettled([admitting.recorded]); // close the row it is recording
    const stage = active.get(message.stageRunId);
    if (stage) {
      stage.monitor.fail(message.reason);
      return { status: 202, body: { cancelled: true } };
    }
    // A running checks command: stop its process group; the executor reports the cancel.
    if (executor.abortChecks(message.stageRunId, message.reason)) return { status: 202, body: { cancelled: true } };
    // Not started yet (or already ended): close the inbox row; the executor checks it before starting a tab.
    const closedRow = await inbox.end(message.stageRunId, ["received", "running"], "cancelled", { kind: "failed", code: message.reason, retryable: false });
    return { status: 200, body: { cancelled: closedRow } };
  }

  async function deliverMessages(message: FactoryRelayMessageOf<"stage.message">) {
    // On disk before any 202: after a hard crash the next start reports these `messages_untyped` instead of losing them.
    const ids = active.get(message.stageRunId)?.queue.fresh(message.messages) ?? message.messages.map((entry) => entry.messageId);
    const recorded = await ledger.add(message.stageRunId, ids).catch((error: unknown) => { log("message ledger write failed", error); return null; });
    if (!recorded) return { status: 503, body: factoryErrorBody("internal_error") };
    const result = admitMessages(message);
    if (result.status !== 202) await ledger.remove(message.stageRunId, recorded).catch((error: unknown) => { log("message ledger write failed", error); });
    return result;
  }

  function admitMessages(message: FactoryRelayMessageOf<"stage.message">) {
    const stage = active.get(message.stageRunId), added = stage?.queue.enqueue(message.messages);
    if (typeof added === "number") {
      stage!.monitor.setWaiting(false); // a person's message answers or follows up an open question: resume the watch
      void stage!.queue.drain();
      return { status: 202, body: { queued: added } };
    }
    // Every 2xx is typed or reported `messages_untyped`; a refusal stays pending at the sender, which retries it.
    if (added === "full") return { status: 429, body: factoryErrorBody("rate_limited") };
    const run = running.get(message.stageRunId)?.message; // no open queue: hold until the tab starts, else the end reports them
    const held = run && !(run.type === "stage.dispatch" && run.stageKind === "checks") ? active.hold(message.stageRunId, message.messages) : "ended";
    if (held === "held") return { status: 202, body: { queued: message.messages.length } };
    return held === "full" ? { status: 429, body: factoryErrorBody("rate_limited") } : { status: 409, body: factoryErrorBody("run_not_active") };
  }

  async function status(message: FactoryRelayMessageOf<"employee.status.request">) {
    const current = active.current();
    const harnesses = await (options.harnessState?.() ?? Promise.resolve([])).catch((error: unknown) => { log("harness state check failed", error); return []; });
    const body: FactoryRelayMessageOf<"employee.status"> = {
      type: "employee.status", employeeId: message.employeeId, slot: options.slot,
      status: running.size > 0 ? "busy" : "ready",
      activeStageRunId: current?.stageRunId ?? [...running.keys()][0] ?? null,
      harnesses: harnesses.slice(0, 8), at: now().toISOString(),
    };
    return { status: 200, body };
  }

  async function sweepWorktrees(): Promise<number> {
    let removed = 0;
    try {
      const ended = await options.store.inboxEndedBefore(new Date(now().getTime() - WORKTREE_KEEP_MS));
      const activeRuns = new Set([...running.values()].map((entry) => entry.message.runId));
      const seen = new Set<string>();
      for (const row of ended) {
        const message = (row.message as { message: InboxMessage }).message;
        if (!message.repo || !message.runId || activeRuns.has(message.runId) || seen.has(message.runId)) continue;
        seen.add(message.runId);
        await options.git.removeWorktree(message.repo, message.runId);
        removed += 1;
      }
    } catch (error: unknown) {
      log("worktree sweep failed", error);
    }
    return removed;
  }

  return {
    handlers() {
      return {
        "stage.dispatch": accept,
        "respond.dispatch": accept,
        "stage.cancel": cancel,
        "stage.message": deliverMessages,
        "employee.status.request": status,
      };
    },
    localRoutes() {
      return createFactoryLocalRoutes({
        active,
        emit: (stageRunId, event) => inbox.emit(stageRunId, event),
        reviewRound: (stageRunId) => {
          const message = running.get(stageRunId)?.message;
          return message?.type === "stage.dispatch" ? message.options.reviewRound ?? 1 : null;
        },
        cwd: (stageRunId) => running.get(stageRunId)?.cwd ?? null,
        callerStageRun: (caller) => options.terminal.callerStageRun(caller),
        log,
      });
    },
    async reconcileOnStart() {
      let reattached = 0;
      let failed = 0;
      // Messages accepted (202) but never typed before a hard crash go back to pending before anything restarts.
      for (const stageRunId of await ledger.stageRunIds().catch((error: unknown) => { log("message ledger read failed", error); return []; })) {
        try {
          const ids = await ledger.read(stageRunId);
          if (await inbox.get(stageRunId)) for (let at = 0; at < ids.length; at += 100) await inbox.emit(stageRunId, { kind: "messages_untyped", messageIds: ids.slice(at, at + 100) });
          await ledger.remove(stageRunId, ids);
        } catch (error: unknown) {
          log("untyped message replay failed", error);
        }
      }
      for (const { entry } of await inbox.unfinished()) {
        const message = entry.message;
        const cwd = cwdFor(message) ?? `${options.homePath}/factory/respond/${message.stageRunId}`;
        const ref = message.type === "stage.dispatch" && message.stageKind === "checks"
          ? undefined
          : await options.terminal.findStageTab(message.stageRunId).catch((error: unknown) => {
            log("stage tab lookup failed", error);
            return undefined;
          });
        const state = ref ? await readStageState(stageDirFor(cwd, message.stageRunId)) : null;
        if (ref && state && running.size === 0 && !admitting) {
          reattached += 1;
          track(message, () => executor.execute(message, { ref, state }), cwdFor(message));
          continue;
        }
        if (await inbox.end(message.stageRunId, ["received", "running"], "failed", { kind: "failed", code: "runner_restarted", retryable: true })) failed += 1;
      }
      void sweepWorktrees();
      return { reattached, failed };
    },
    sweepWorktrees,
    async idle() {
      while (running.size > 0) await Promise.allSettled([...running.values()].map((entry) => entry.done));
      await inbox.flush();
    },
    async close() {
      closed = true;
      clearInterval(sweepTimer);
      // Live tabs keep running; the watch stops here and the next start reattaches them by label.
      active.current()?.monitor.stop();
      executor.abortChecks(null, "runner_restarted");
      await Promise.race([
        Promise.allSettled([...running.values()].map((entry) => entry.done)),
        new Promise((resolve) => { setTimeout(resolve, 5_000).unref?.(); }),
      ]);
      await inbox.close();
    },
  };
}
