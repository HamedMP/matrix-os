import type { Hono } from "hono";
import { z } from "zod/v4";
import { BOUND_CRON_JOBS_PATH, BOUND_CRON_RUNS_ACTION, CRON_JOBS_PATH, CronRunSchema } from "@matrix-os/contracts/schedules";
import { CRON_RUN_LIMITS, type CronRunRecord, type CronRunRepository } from "./run-repository.js";
import { refuseBoundScheduleRead } from "./schedule-target.js";
import type { CronService } from "./service.js";

export interface CronRunHistoryAccess {
  ownerId: string;
  runs: CronRunRepository;
}

const UNAVAILABLE = "Schedule runs are unavailable right now";
const CronJobIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

function toCronRun(record: CronRunRecord) {
  return CronRunSchema.parse({
    runId: record.runId,
    scheduleId: record.jobId,
    startedAt: record.startedAt,
    durationMs: record.durationMs,
    status: record.status,
    summary: record.summary,
    exitCode: null,
    open: record.status === "failed" ? "logs" : "chat",
    // The existing channel delivery has no canonical Chat conversation to open.
    chatId: null,
  });
}

export function registerCronScheduleReads(app: Hono, {
  cronService, runtimeOwnerId, history, logBestEffortFailure,
}: {
  cronService: Pick<CronService, "listJobs">;
  runtimeOwnerId?: string;
  history?: CronRunHistoryAccess;
  logBestEffortFailure(context: string, error: unknown): void;
}) {
  app.get(BOUND_CRON_JOBS_PATH, async (c) => {
    const denied = refuseBoundScheduleRead(c, runtimeOwnerId, history?.ownerId);
    if (denied) return denied;
    const jobs = cronService.listJobs();
    if (!history || !jobs.length) return c.json(jobs);
    try {
      const latest = await history.runs.latestByJob(history.ownerId, jobs.map((job) => job.id));
      return c.json(jobs.map((job) => {
        const lastRun = latest.get(job.id);
        return lastRun ? { ...job, lastRun: toCronRun(lastRun) } : job;
      }));
    } catch (error: unknown) {
      logBestEffortFailure("Cron latest runs unavailable", error);
      return c.json(jobs);
    }
  });

  app.get(`${CRON_JOBS_PATH}/:id/${BOUND_CRON_RUNS_ACTION}`, async (c) => {
    const denied = refuseBoundScheduleRead(c, runtimeOwnerId, history?.ownerId);
    if (denied) return denied;
    const id = CronJobIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Invalid cron job id" }, 400);
    if (!history) return c.json({ error: UNAVAILABLE }, 503);
    try {
      const records = await history.runs.list({ ownerId: history.ownerId, jobId: id.data, limit: CRON_RUN_LIMITS.listMax });
      return c.json({ runs: records.map(toCronRun) });
    } catch (error: unknown) {
      logBestEffortFailure("Cron run history read failed", error);
      return c.json({ error: UNAVAILABLE }, 503);
    }
  });
}
