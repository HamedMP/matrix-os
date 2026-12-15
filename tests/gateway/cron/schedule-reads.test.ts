import { Hono } from "hono";
import { Kysely } from "kysely";
import { afterEach, expect, it, vi } from "vitest";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { createCronChannelTrigger } from "../../../packages/gateway/src/cron/channel-trigger.js";
import { openCronRunHistory, type CronRunDatabase } from "../../../packages/gateway/src/cron/run-repository.js";
import { registerCronScheduleReads } from "../../../packages/gateway/src/cron/run-routes.js";
import type { CronJob } from "../../../packages/gateway/src/cron/types.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

const ownerId = "owner_a";
const job: CronJob = {
  id: "daily", name: "Daily reminder", message: "Check in",
  schedule: { type: "cron", cron: "0 9 * * *" }, target: { channel: "push", chatId: "owner" },
  createdAt: "2026-12-11T09:00:00.000Z",
};
const listPath = "/api/cron/for-computer";
const historyPath = "/api/cron/daily/runs-for-computer";
const target = { ownerId, machineId: "machine-current", runtimeSlot: "owned-laptop" };
const request = (change: Partial<typeof target> = {}) => ({
  headers: { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader({ ...target, ...change }) },
});
afterEach(() => vi.unstubAllEnvs());

function makeApp(principal = ownerId) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    markAuthContextReady(c);
    setPlatformVerifiedPrincipal(c, principal);
    await next();
  });
  return app;
}

it("returns real channel history and the latest run only on the exact computer", async () => {
  vi.stubEnv("MATRIX_MACHINE_ID", target.machineId);
  vi.stubEnv("MATRIX_RUNTIME_SLOT", target.runtimeSlot);
  const storage = await createTestPGlite();
  const db = new Kysely<CronRunDatabase>({ dialect: storage.dialect });
  try {
    const logBestEffortFailure = vi.fn();
    const runs = await openCronRunHistory(db, ownerId, logBestEffortFailure);
    expect(runs).not.toBeNull();
    if (!runs) throw new Error("Run history did not open");
    const history = { ownerId, runs };
    const send = vi.fn(async () => {});
    const onTrigger = createCronChannelTrigger({ channelManager: { send }, history, logBestEffortFailure });
    await onTrigger(job);
    await onTrigger({ ...job, id: "other" });
    await runs.begin({ ownerId: "another_owner", jobId: job.id, trigger: "schedule" });
    const listJobs = vi.fn(() => [job]);
    const options = { cronService: { listJobs }, history, runtimeOwnerId: ownerId, logBestEffortFailure };
    const app = makeApp();
    registerCronScheduleReads(app, options);
    for (const path of [listPath, historyPath]) {
      expect((await app.request(path)).status).toBe(400);
      for (const change of [{ machineId: "retired-machine" }, { runtimeSlot: "primary" }, { ownerId: "another_owner" }]) {
        expect((await app.request(path, request(change))).status).toBe(409);
      }
    }
    const anotherOwner = makeApp("another_owner");
    registerCronScheduleReads(anotherOwner, options);
    expect((await anotherOwner.request(historyPath, request({ ownerId: "another_owner" }))).status).toBe(403);
    const wrongHistoryOwner = makeApp();
    registerCronScheduleReads(wrongHistoryOwner, { ...options, history: { ...history, ownerId: "another_owner" } });
    expect((await wrongHistoryOwner.request(historyPath, request())).status).toBe(403);
    expect(listJobs).not.toHaveBeenCalled();

    const response = await app.request(historyPath, request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const result = await response.json();
    expect(result.runs).toEqual([expect.objectContaining({ scheduleId: job.id, status: "succeeded", chatId: null })]);
    expect(await (await app.request(listPath, request())).json()).toEqual([{ ...job, lastRun: result.runs[0] }]);
    expect((await app.request("/api/cron/bad:id/runs-for-computer", request())).status).toBe(400);
    expect((await app.request("/api/cron/daily/run", { ...request(), method: "POST" })).status).toBe(404);
    expect(logBestEffortFailure).not.toHaveBeenCalled();
  } finally {
    await db.destroy();
  }
}, 30_000);
