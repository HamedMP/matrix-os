/** `GET /api/cron/:id/runs` and `POST /api/cron/:id/run` (spec 2796). */
import type { Context, Hono, MiddlewareHandler } from "hono";
import { BOUND_CRON_RUNS_ACTION, CRON_JOBS_PATH, CronRunSchema, type CronRun } from "@matrix-os/contracts/schedules";
import { isRequestPrincipalError, mapRequestPrincipalError, requireRequestPrincipal } from "../request-principal.js";
import type { CronJobRunner } from "./agent-runner.js";
import { CRON_RUN_LIMITS, type CronRunRecord, type CronRunRepository } from "./run-repository.js";
import { CronJobIdSchema } from "./schemas.js";
import { refuseBoundScheduleRead } from "./schedule-target.js";
import type { CronService } from "./service.js";

/** Run history and the runner, scoped to the computer owner. Absent when the gateway has no owner database. */
export interface CronRunsAccess {
  ownerId: string;
  runs: CronRunRepository | null;
  runner: CronJobRunner;
}

const UNAVAILABLE = "Schedule runs are unavailable right now";

/** The wire shape of a run: the contract's schedule run without the reader's schedule name and computer. */
export function toCronRun(record: CronRunRecord): CronRun {
  return CronRunSchema.parse({
    runId: record.runId,
    scheduleId: record.jobId,
    startedAt: record.startedAt,
    durationMs: record.durationMs,
    status: record.status,
    summary: record.summary,
    exitCode: null,
    open: record.status === "failed" ? "logs" : "chat",
    // Runs use kernel sessions, not canonical chats, so there is no chat to open yet.
    chatId: null,
  });
}

/** The request principal, or the generic error response for a missing or misconfigured one. */
function principalFailure(c: Context): Response | null {
  try {
    requireRequestPrincipal(c);
    return null;
  } catch (error: unknown) {
    if (!isRequestPrincipalError(error)) throw error;
    const mapped = mapRequestPrincipalError(error, UNAVAILABLE);
    if (mapped.log) console.error("[cron] Run route request principal misconfigured:", error.name);
    return c.json(mapped.body, mapped.status);
  }
}

export function registerCronRunRoutes(app: Hono, options: {
  cronService: CronService;
  access: CronRunsAccess | undefined;
  bodyLimit: MiddlewareHandler;
  logBestEffortFailure(context: string, error: unknown): void;
}): void {
  const { cronService, access, logBestEffortFailure } = options;

  async function listRuns(c: Context, jobId: string) {
    const id = CronJobIdSchema.safeParse(jobId);
    if (!id.success) return c.json({ error: "Invalid cron job id" }, 400);
    if (!access?.runs) return c.json({ error: UNAVAILABLE }, 503);
    try {
      const records = await access.runs.list({ ownerId: access.ownerId, jobId: id.data, limit: CRON_RUN_LIMITS.listMax });
      return c.json({ runs: records.map(toCronRun) });
    } catch (error: unknown) {
      logBestEffortFailure("Cron run history read failed", error);
      return c.json({ error: UNAVAILABLE }, 503);
    }
  }
  app.get("/api/cron/:id/runs", (c) => principalFailure(c) ?? listRuns(c, c.req.param("id")));
  app.get(`${CRON_JOBS_PATH}/:id/${BOUND_CRON_RUNS_ACTION}`, (c) => refuseBoundScheduleRead(c, access?.ownerId) ?? listRuns(c, c.req.param("id")));

  app.post("/api/cron/:id/run", options.bodyLimit, async (c) => {
    const denied = principalFailure(c);
    if (denied) return denied;
    const id = CronJobIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Invalid cron job id" }, 400);
    if (!access?.runs) return c.json({ error: UNAVAILABLE }, 503);
    const job = cronService.listJobs().find((candidate) => candidate.id === id.data);
    if (!job) return c.json({ error: "Not found" }, 404);
    try {
      const result = await access.runner.runNow(job);
      switch (result.status) {
        case "started":
          void result.done.catch((error: unknown) => logBestEffortFailure("Cron run did not settle", error));
          return c.json({ run: toCronRun(result.run) }, 202);
        case "busy":
          return c.json({ error: "This schedule is already running" }, 409);
        case "capacity":
          return c.json({ error: "Too many schedules are running; try again shortly" }, 429);
        case "not_runnable":
          return c.json({ error: "This schedule sends a reminder and has no run to start" }, 409);
        case "unavailable":
          return c.json({ error: UNAVAILABLE }, 503);
      }
    } catch (error: unknown) {
      logBestEffortFailure("Cron run could not start", error);
      return c.json({ error: UNAVAILABLE }, 503);
    }
  });
}
