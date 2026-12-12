/** Sends a scheduled job's message to the channel its `cron.json` target names. */
import { formatForChannel } from "../channels/format.js";
import type { ChannelManager } from "../channels/manager.js";
import type { CronRunRepository } from "./run-repository.js";
import type { CronJob } from "./types.js";

export function createCronChannelTrigger(options: {
  channelManager: Pick<ChannelManager, "send">;
  history?: {
    ownerId: string;
    runs: {
      begin(input: Parameters<CronRunRepository["begin"]>[0]): Promise<{ runId: string } | null>;
      finish(input: Parameters<CronRunRepository["finish"]>[0]): Promise<unknown>;
    };
  };
  logBestEffortFailure(context: string, error: unknown): void;
}): (job: CronJob) => Promise<void> {
  return async (job) => {
    const channel = job.target?.channel;
    const chatId = job.target?.chatId;
    if (!channel || !chatId) return;
    const history = options.history;
    const recording = history?.runs.begin({ ownerId: history.ownerId, jobId: job.id, trigger: "schedule" }).catch((error: unknown) => {
      options.logBestEffortFailure("Cron run history could not start", error);
      return null;
    });
    let outcome: "succeeded" | "failed" = "succeeded";
    try {
      // Scheduled messages name no owner; the push channel sends them to this computer's owner only.
      await options.channelManager.send({ channelId: channel, chatId, text: formatForChannel(channel, job.message) });
    } catch (err: unknown) {
      outcome = "failed";
      options.logBestEffortFailure(`Scheduled message to ${channel} failed`, err);
    }
    const run = await recording;
    if (history && run) {
      await history.runs.finish({ ownerId: history.ownerId, runId: run.runId, status: outcome,
        summary: outcome === "failed" ? "Failed" : "Completed", failureCode: outcome === "failed" ? "failed" : null, sessionId: null,
      }).catch((error: unknown) => options.logBestEffortFailure("Cron run history could not settle", error));
    }
  };
}
