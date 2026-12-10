/**
 * What a gateway cron job does when it fires (spec 2796). A job with a channel target sends its text to that
 * channel, as before. Any other job runs its message as a prompt through the kernel dispatcher (the Matrix agent),
 * resuming the job's previous session so its runs read as one conversation, and every run lands in the owner's
 * run history. A run that fails, is refused, times out or is stopped settles as `failed` with a fixed summary.
 */
import type { KernelEvent } from "@matrix-os/kernel";
import { formatForChannel } from "../channels/format.js";
import type { ChannelManager } from "../channels/manager.js";
import type { ConversationStore } from "../conversations.js";
import type { Dispatcher } from "../dispatcher.js";
import { createCronChannelTrigger } from "./channel-trigger.js";
import {
  CRON_RUN_FAILURE_SUMMARY, boundCronRunSummary,
  type CronRunFailureCode, type CronRunRecord, type CronRunRepository, type CronRunTrigger,
} from "./run-repository.js";
import type { CronJob } from "./types.js";

/** A run longer than this is aborted and recorded as timed out. */
export const CRON_RUN_TIMEOUT_MS = 20 * 60_000;
/** Agent runs at once across all jobs; further occurrences are recorded as skipped. */
export const CRON_MAX_CONCURRENT_RUNS = 4;
/** A job's session is resumed until it has carried this many runs; then the next run starts fresh. */
export const CRON_SESSION_MAX_RUNS = 25;

export type CronRunNowResult =
  | { status: "started"; run: CronRunRecord; done: Promise<void> }
  | { status: "busy" }
  /** Too many schedules are running at once. */
  | { status: "capacity" }
  /** The job sends a channel reminder (or predates agent runs); it has no agent run to start. */
  | { status: "not_runnable" }
  /** No run history store, so a run could not be recorded or reported. */
  | { status: "unavailable" };

export interface CronJobRunnerOptions {
  /** The computer owner: cron.json belongs to this computer, so its runs do too. */
  ownerId: string;
  runs: CronRunRepository | null;
  dispatcher: Pick<Dispatcher, "dispatch">;
  channelManager: Pick<ChannelManager, "send">;
  conversations?: Pick<ConversationStore, "begin" | "addUserMessage" | "appendAssistantText">;
  finalize?(sessionId: string): void | Promise<void>;
  logBestEffortFailure(context: string, error: unknown): void;
  timeoutMs?: number;
  maxConcurrent?: number;
}

export interface CronJobRunner {
  /** The scheduler's entry point. Resolves once the run has settled and been recorded. */
  trigger(job: CronJob): Promise<void>;
  runNow(job: CronJob): Promise<CronRunNowResult>;
  /** Aborts every run in flight; each settles as `interrupted`. */
  stop(): void;
}

/**
 * True for a job that runs its message through the Matrix agent: no channel target, and saved with `runAs`
 * (every job the routes and `schedules.create` make). Jobs saved before spec 2796 without either keep doing
 * nothing when they fire, so a stored reminder text never becomes a paid agent prompt on its own.
 */
export function isAgentCronJob(job: CronJob): boolean {
  return !(job.target?.channel && job.target?.chatId) && job.runAs !== undefined;
}

interface Outcome { status: "succeeded" | "failed"; summary: string; failureCode: CronRunFailureCode | null; sessionId: string | null }

function firstLine(text: string): string {
  const line = text.split(/\r?\n/).map((candidate) => candidate.replace(/^[#>*\-\s]+/, "").trim()).find((candidate) => candidate.length > 0);
  return boundCronRunSummary(line ?? "");
}

export function createCronJobRunner(options: CronJobRunnerOptions): CronJobRunner {
  const { ownerId, runs, dispatcher, logBestEffortFailure } = options;
  const timeoutMs = options.timeoutMs ?? CRON_RUN_TIMEOUT_MS;
  const maxConcurrent = options.maxConcurrent ?? CRON_MAX_CONCURRENT_RUNS;
  const sendToChannel = createCronChannelTrigger({ channelManager: options.channelManager, logBestEffortFailure });
  // jobId -> the abort controller of its run in flight. At most `maxConcurrent` entries; removed when a run settles.
  const active = new Map<string, AbortController>();
  let stopping = false;

  function failed(code: CronRunFailureCode, sessionId: string | null): Outcome {
    return { status: "failed", summary: CRON_RUN_FAILURE_SUMMARY[code], failureCode: code, sessionId };
  }

  async function resumeSession(jobId: string): Promise<string | undefined> {
    if (!runs) return undefined;
    try {
      return (await runs.resumeSession(ownerId, jobId, CRON_SESSION_MAX_RUNS)) ?? undefined;
    } catch (error: unknown) {
      logBestEffortFailure("Cron run session lookup failed", error);
      return undefined;
    }
  }

  async function execute(job: CronJob, controller: AbortController): Promise<Outcome> {
    let sessionId: string | null = null;
    let reply = "";
    let refused = false;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    timer.unref?.();
    const conversations = options.conversations;
    try {
      const resume = await resumeSession(job.id);
      await dispatcher.dispatch(job.message, resume, async (event: KernelEvent) => {
        if (event.type === "init") {
          sessionId = event.sessionId;
          conversations?.begin(event.sessionId);
          conversations?.addUserMessage(event.sessionId, job.message);
        } else if (event.type === "text") {
          reply += event.text;
          if (sessionId) conversations?.appendAssistantText(sessionId, event.text);
        } else if (event.type === "refusal") {
          refused = true;
        } else if (event.type === "result" && sessionId) {
          await options.finalize?.(sessionId);
        }
      }, { senderId: "cron", senderName: job.name }, controller, { fundedRequestClass: "background" });
    } catch (error: unknown) {
      if (stopping) return failed("interrupted", sessionId);
      if (timedOut) return failed("timeout", sessionId);
      logBestEffortFailure(`Scheduled run of ${job.id} failed`, error);
      return failed("failed", sessionId);
    } finally {
      clearTimeout(timer);
    }
    if (stopping && controller.signal.aborted) return failed("interrupted", sessionId);
    if (timedOut) return failed("timeout", sessionId);
    if (refused) return failed("refused", sessionId);
    return { status: "succeeded", summary: firstLine(reply), failureCode: null, sessionId };
  }

  async function notifyFailure(job: CronJob): Promise<void> {
    if (job.notify === false || stopping) return;
    try {
      await options.channelManager.send({
        channelId: "push",
        chatId: `cron-${job.id}`,
        text: formatForChannel("push", `Schedule "${job.name.slice(0, 80)}" failed. Open Schedules to see the run.`),
      });
    } catch (error: unknown) {
      logBestEffortFailure("Scheduled run failure notice failed", error);
    }
  }

  /** Runs and settles one claimed run; never rejects. */
  async function settle(job: CronJob, run: CronRunRecord | null, controller: AbortController): Promise<void> {
    try {
      const outcome = await execute(job, controller);
      if (run && runs) {
        try {
          await runs.finish({ ownerId, runId: run.runId, ...outcome });
        } catch (error: unknown) {
          logBestEffortFailure("Cron run could not be recorded", error);
        }
      }
      if (outcome.status === "failed" && outcome.failureCode !== "interrupted") await notifyFailure(job);
    } finally {
      if (active.get(job.id) === controller) active.delete(job.id);
    }
  }

  async function recordSkip(job: CronJob, trigger: CronRunTrigger, code: "overlap" | "capacity"): Promise<void> {
    if (!runs) return;
    try {
      await runs.skip({ ownerId, jobId: job.id, trigger, summary: CRON_RUN_FAILURE_SUMMARY[code], failureCode: code });
    } catch (error: unknown) {
      logBestEffortFailure("Skipped cron run could not be recorded", error);
    }
  }

  /** Claims the job's run slot in memory, then in the run history. */
  async function claim(job: CronJob, trigger: CronRunTrigger): Promise<
    { status: "claimed"; run: CronRunRecord | null; controller: AbortController } | { status: "overlap" | "capacity" }
  > {
    if (active.has(job.id)) return { status: "overlap" };
    if (active.size >= maxConcurrent) return { status: "capacity" };
    const controller = new AbortController();
    active.set(job.id, controller);
    if (!runs) return { status: "claimed", run: null, controller };
    try {
      const run = await runs.begin({ ownerId, jobId: job.id, trigger });
      if (!run) {
        active.delete(job.id);
        return { status: "overlap" };
      }
      return { status: "claimed", run, controller };
    } catch (error: unknown) {
      active.delete(job.id);
      throw error;
    }
  }

  return {
    async trigger(job) {
      if (!isAgentCronJob(job)) return sendToChannel(job);
      if (stopping) return;
      let claimed: Awaited<ReturnType<typeof claim>>;
      try {
        claimed = await claim(job, "schedule");
      } catch (error: unknown) {
        // The schedule still runs when its history cannot be written; the run is simply not listed.
        logBestEffortFailure("Cron run could not be started in history", error);
        if (active.has(job.id) || active.size >= maxConcurrent) return;
        const controller = new AbortController();
        active.set(job.id, controller);
        return settle(job, null, controller);
      }
      if (claimed.status !== "claimed") return recordSkip(job, "schedule", claimed.status);
      return settle(job, claimed.run, claimed.controller);
    },

    async runNow(job) {
      if (!isAgentCronJob(job)) return { status: "not_runnable" };
      if (!runs || stopping) return { status: "unavailable" };
      const claimed = await claim(job, "manual");
      if (claimed.status === "capacity") return { status: "capacity" };
      if (claimed.status !== "claimed") return { status: "busy" };
      const run = claimed.run!;
      return { status: "started", run, done: settle(job, run, claimed.controller) };
    },

    stop() {
      stopping = true;
      for (const controller of active.values()) controller.abort();
    },
  };
}
