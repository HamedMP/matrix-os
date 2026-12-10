import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely } from "kysely";
import {
  bootstrapCronRunDatabase, createCronRunRepository, cronRunOwnerId, openCronRunHistory,
  type CronRunDatabase, type CronRunRepository,
} from "../../../packages/gateway/src/cron/run-repository.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

// Outcome: Studio's Runs page shows what each schedule run really did, from owner Postgres.
// Faults detected: two runs of one job at once, unbounded history, another owner's runs leaking
// into a list, runs left "running" forever after a restart, and duration never recorded.

const OWNER = "owner_a";
const at = (iso: string) => new Date(iso);

let db: Kysely<CronRunDatabase>;
let runs: CronRunRepository;

beforeEach(async () => {
  const pglite = await createTestPGlite();
  db = new Kysely<CronRunDatabase>({ dialect: pglite.dialect });
  await bootstrapCronRunDatabase(db);
  runs = createCronRunRepository(db, { perJob: 3, perOwner: 5 });
}, 30_000);

afterEach(async () => { await db.destroy(); });

describe("cron run history", () => {
  it("records a run from start to finish with its duration and summary", async () => {
    const started = await runs.begin({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", now: at("2026-12-10T09:00:00.000Z") });
    expect(started).toMatchObject({ jobId: "job-1", status: "running", durationMs: null, summary: "Running", trigger: "schedule" });
    expect(started!.runId).toMatch(/^cr_[a-f0-9]{32}$/);

    const finished = await runs.finish({
      ownerId: OWNER, runId: started!.runId, status: "succeeded", summary: "3 PRs reviewed", failureCode: null,
      sessionId: "sess-1", now: at("2026-12-10T09:00:42.500Z"),
    });
    expect(finished).toMatchObject({ status: "succeeded", durationMs: 42_500, summary: "3 PRs reviewed", sessionId: "sess-1" });
    expect(await runs.list({ ownerId: OWNER, jobId: "job-1", limit: 10 })).toEqual([finished]);
  });

  it("refuses a second running run of the same job and lets another job start", async () => {
    const first = await runs.begin({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", now: at("2026-12-10T09:00:00Z") });
    expect(first).not.toBeNull();
    expect(await runs.begin({ ownerId: OWNER, jobId: "job-1", trigger: "manual", now: at("2026-12-10T09:00:01Z") })).toBeNull();
    expect(await runs.begin({ ownerId: OWNER, jobId: "job-2", trigger: "manual", now: at("2026-12-10T09:00:01Z") })).not.toBeNull();
    expect(await runs.begin({ ownerId: "owner_b", jobId: "job-1", trigger: "manual", now: at("2026-12-10T09:00:01Z") })).not.toBeNull();
  });

  it("does not finish a run twice", async () => {
    const run = await runs.begin({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", now: at("2026-12-10T09:00:00Z") });
    await runs.finish({ ownerId: OWNER, runId: run!.runId, status: "failed", summary: "Failed: timed out", failureCode: "timeout", sessionId: null, now: at("2026-12-10T09:20:00Z") });
    expect(await runs.finish({ ownerId: OWNER, runId: run!.runId, status: "succeeded", summary: "Done", failureCode: null, sessionId: null, now: at("2026-12-10T09:21:00Z") })).toBeNull();
    expect((await runs.list({ ownerId: OWNER, jobId: "job-1", limit: 10 }))[0]).toMatchObject({ status: "failed", failureCode: "timeout" });
  });

  it("records a skipped occurrence as settled, with no duration", async () => {
    const skipped = await runs.skip({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", summary: "Skipped: the previous run was still going", failureCode: "overlap", now: at("2026-12-10T09:00:00Z") });
    expect(skipped).toMatchObject({ status: "skipped", durationMs: null, failureCode: "overlap" });
  });

  it("lists newest first, only the owner's runs, filtered by job and bounded", async () => {
    for (const [index, jobId] of ["job-1", "job-2", "job-1"].entries()) {
      await runs.skip({ ownerId: OWNER, jobId, trigger: "schedule", summary: "Skipped", failureCode: "overlap", now: at(`2026-12-10T0${index}:00:00Z`) });
    }
    await runs.skip({ ownerId: "owner_b", jobId: "job-1", trigger: "schedule", summary: "Skipped", failureCode: "overlap", now: at("2026-12-10T05:00:00Z") });

    const all = await runs.list({ ownerId: OWNER, limit: 10 });
    expect(all.map((run) => [run.jobId, run.startedAt])).toEqual([
      ["job-1", "2026-12-10T02:00:00.000Z"], ["job-2", "2026-12-10T01:00:00.000Z"], ["job-1", "2026-12-10T00:00:00.000Z"],
    ]);
    expect((await runs.list({ ownerId: OWNER, jobId: "job-1", limit: 10 })).map((run) => run.startedAt)).toEqual([
      "2026-12-10T02:00:00.000Z", "2026-12-10T00:00:00.000Z",
    ]);
    expect(await runs.list({ ownerId: OWNER, limit: 1 })).toHaveLength(1);
  });

  it("keeps only the latest runs per job and per owner, in the same write", async () => {
    for (let minute = 0; minute < 5; minute += 1) {
      await runs.skip({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", summary: "Skipped", failureCode: "overlap", now: at(`2026-12-10T09:0${minute}:00Z`) });
    }
    expect((await runs.list({ ownerId: OWNER, jobId: "job-1", limit: 10 })).map((run) => run.startedAt)).toEqual([
      "2026-12-10T09:04:00.000Z", "2026-12-10T09:03:00.000Z", "2026-12-10T09:02:00.000Z",
    ]);
    for (const jobId of ["job-2", "job-3", "job-4"]) {
      await runs.skip({ ownerId: OWNER, jobId, trigger: "schedule", summary: "Skipped", failureCode: "overlap", now: at("2026-12-10T10:00:00Z") });
    }
    const all = await runs.list({ ownerId: OWNER, limit: 100 });
    expect(all).toHaveLength(5);
    expect(all.map((run) => run.startedAt)).not.toContain("2026-12-10T09:02:00.000Z");
  });

  it("prunes when a run starts, not only when one is skipped", async () => {
    for (let minute = 0; minute < 5; minute += 1) {
      const run = await runs.begin({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", now: at(`2026-12-10T09:0${minute}:00Z`) });
      await runs.finish({ ownerId: OWNER, runId: run!.runId, status: "succeeded", summary: "Done", failureCode: null, sessionId: null, now: at(`2026-12-10T09:0${minute}:30Z`) });
    }
    expect(await runs.list({ ownerId: OWNER, jobId: "job-1", limit: 10 })).toHaveLength(3);
  });

  it("never prunes a run that is still going", async () => {
    const running = await runs.begin({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", now: at("2026-12-10T08:00:00Z") });
    for (let minute = 0; minute < 4; minute += 1) {
      await runs.skip({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", summary: "Skipped", failureCode: "overlap", now: at(`2026-12-10T09:0${minute}:00Z`) });
    }
    expect((await runs.list({ ownerId: OWNER, jobId: "job-1", limit: 10 })).map((run) => run.runId)).toContain(running!.runId);
  });

  it("marks runs left running by a stopped gateway as interrupted", async () => {
    const stale = await runs.begin({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", now: at("2026-12-10T09:00:00Z") });
    const other = await runs.begin({ ownerId: "owner_b", jobId: "job-1", trigger: "schedule", now: at("2026-12-10T09:00:00Z") });
    expect(await runs.reconcileInterrupted(OWNER, at("2026-12-10T09:30:00Z"))).toBe(1);
    expect((await runs.list({ ownerId: OWNER, limit: 10 }))[0]).toMatchObject({
      runId: stale!.runId, status: "failed", failureCode: "interrupted", durationMs: 30 * 60_000,
    });
    expect((await runs.list({ ownerId: "owner_b", limit: 10 }))[0]).toMatchObject({ runId: other!.runId, status: "running" });
    expect(await runs.begin({ ownerId: OWNER, jobId: "job-1", trigger: "manual", now: at("2026-12-10T09:31:00Z") })).not.toBeNull();
  });

  it("resumes the job's latest session until it has carried enough runs", async () => {
    expect(await runs.resumeSession(OWNER, "job-1", 2)).toBeNull();
    for (const minute of [0, 1]) {
      const run = await runs.begin({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", now: at(`2026-12-10T09:0${minute}:00Z`) });
      await runs.finish({ ownerId: OWNER, runId: run!.runId, status: "succeeded", summary: "Done", failureCode: null, sessionId: "sess-1", now: at(`2026-12-10T09:0${minute}:30Z`) });
      if (minute === 0) expect(await runs.resumeSession(OWNER, "job-1", 2)).toBe("sess-1");
    }
    expect(await runs.resumeSession(OWNER, "job-1", 2)).toBeNull();
    expect(await runs.resumeSession(OWNER, "job-2", 2)).toBeNull();
  });

  it("reads the latest run of each job and deletes a job's history", async () => {
    await runs.skip({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", summary: "Old", failureCode: "overlap", now: at("2026-12-10T08:00:00Z") });
    await runs.skip({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", summary: "New", failureCode: "overlap", now: at("2026-12-10T09:00:00Z") });
    await runs.skip({ ownerId: OWNER, jobId: "job-2", trigger: "schedule", summary: "Two", failureCode: "overlap", now: at("2026-12-10T07:00:00Z") });
    const latest = await runs.latestByJob(OWNER, ["job-1", "job-2", "job-3"]);
    expect([...latest.entries()].map(([id, run]) => [id, run.summary])).toEqual([["job-1", "New"], ["job-2", "Two"]]);

    expect(await runs.deleteForJob(OWNER, "job-1")).toBe(2);
    expect(await runs.list({ ownerId: OWNER, limit: 10 })).toHaveLength(1);
  });

  it("settles a stopped gateway's runs when history opens, and runs unrecorded without a database", async () => {
    const stale = await runs.begin({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", now: at("2026-12-10T09:00:00Z") });
    const log = vi.fn();
    const reopened = await openCronRunHistory(db, OWNER, log);
    expect(reopened).not.toBeNull();
    expect((await runs.list({ ownerId: OWNER, limit: 1 }))[0]).toMatchObject({ runId: stale!.runId, status: "failed", failureCode: "interrupted" });
    expect(await openCronRunHistory(null, OWNER, log)).toBeNull();
    expect(log).not.toHaveBeenCalled();
  });

  it("names the computer owner from the environment and falls back safely", () => {
    expect(cronRunOwnerId({ MATRIX_USER_ID: " user_1 " })).toBe("user_1");
    expect(cronRunOwnerId({ MATRIX_CLERK_USER_ID: "user_2" })).toBe("user_2");
    expect(cronRunOwnerId({ MATRIX_USER_ID: "bad id!" })).toBe("owner");
    expect(cronRunOwnerId({})).toBe("owner");
  });

  it("applies the schema once even when two gateways start together", async () => {
    await Promise.all([bootstrapCronRunDatabase(db), bootstrapCronRunDatabase(db)]);
    const versions = await db.selectFrom("cron_run_schema_migrations").select("version").execute();
    expect(versions.map((row) => Number(row.version))).toEqual([1]);
  });
});
