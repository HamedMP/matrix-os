/**
 * Gateway cron startup (spec 2796): jobs from `~/system/cron.json`, run history in owner Postgres, and the runner
 * that sends reminders to their channel or runs agent jobs through the kernel dispatcher. History opens (and
 * settles runs a stopped gateway left `running`) before the scheduler starts, so no new run races that cleanup.
 */
import { join } from "node:path";
import type { Kysely } from "kysely";
import type { ChannelManager } from "../channels/manager.js";
import type { ConversationStore } from "../conversations.js";
import { createCronJobRunner } from "../cron/agent-runner.js";
import { cronRunOwnerId, openCronRunHistory, type CronRunDatabase } from "../cron/run-repository.js";
import type { CronRunsAccess } from "../cron/run-routes.js";
import { createCronService, type CronService } from "../cron/service.js";
import { createCronStore } from "../cron/store.js";
import type { Dispatcher } from "../dispatcher.js";
import { registerScheduleOperations, type ScheduleOperationServices } from "../schedules/operations.js";

const COMPUTER_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** This computer as schedules name it: its runtime slot or handle; always on (a VPS or an owned host). */
export function scheduleComputer(env: NodeJS.ProcessEnv = process.env): ScheduleOperationServices["computer"] {
  const id = [env.MATRIX_RUNTIME_SLOT, env.MATRIX_HANDLE].map((value) => value?.trim()).find((value) => value && COMPUTER_ID.test(value));
  return { computerId: id ?? "local", label: env.MATRIX_HANDLE?.trim().slice(0, 80) || "This computer", kind: "matrix", online: true, alwaysOn: true };
}

export async function startGatewayCron(options: {
  homePath: string;
  ownerDatabase: Kysely<CronRunDatabase> | null;
  dispatcher: Pick<Dispatcher, "dispatch">;
  channelManager: Pick<ChannelManager, "send">;
  conversations: Pick<ConversationStore, "begin" | "addUserMessage" | "appendAssistantText">;
  finalize(sessionId: string): Promise<void>;
  /** Scheduled dispatch waits for this (channel adapters starting). */
  catchUpAfter: Promise<unknown>;
  /** Bot routines for `schedules.*`; read per call because bot services start later. */
  routines: ScheduleOperationServices["routines"];
  /** This computer's owners; only they may use `schedules.*`. */
  ownerIds: readonly string[];
  logBestEffortFailure(context: string, error: unknown): void;
}): Promise<{ cronService: CronService; cronRuns: CronRunsAccess; stopCron(): void }> {
  const { logBestEffortFailure } = options;
  const ownerId = cronRunOwnerId();
  const runs = await openCronRunHistory(options.ownerDatabase, ownerId, logBestEffortFailure);
  const runner = createCronJobRunner({
    ownerId, runs, dispatcher: options.dispatcher, channelManager: options.channelManager,
    conversations: options.conversations, finalize: options.finalize, logBestEffortFailure,
  });
  const cronService = createCronService({
    store: createCronStore(join(options.homePath, "system", "cron.json")),
    catchUpAfter: options.catchUpAfter,
    onTrigger: (job) => {
      void runner.trigger(job).catch((error: unknown) => logBestEffortFailure(`Scheduled job ${job.id} failed`, error));
    },
  });
  cronService.start();
  const cronRuns: CronRunsAccess = { ownerId, runs, runner };
  const releaseOperations = registerScheduleOperations({ cronService, cronRuns, routines: options.routines, computer: scheduleComputer(), ownerIds: options.ownerIds });
  return {
    cronService,
    cronRuns,
    stopCron() {
      releaseOperations();
      cronService.stop();
      runner.stop();
    },
  };
}
