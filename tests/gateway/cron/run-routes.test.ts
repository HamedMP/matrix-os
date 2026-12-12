import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import type { KernelEvent } from "@matrix-os/kernel";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { CronRunListResponseSchema, CronRunStartResponseSchema } from "@matrix-os/contracts/schedules";
import { createCronJobRunner, type CronJobRunner } from "../../../packages/gateway/src/cron/agent-runner.js";
import {
  bootstrapCronRunDatabase, createCronRunRepository, type CronRunDatabase, type CronRunRepository,
} from "../../../packages/gateway/src/cron/run-repository.js";
import { createCronService, type CronService } from "../../../packages/gateway/src/cron/service.js";
import { createCronStore } from "../../../packages/gateway/src/cron/store.js";
import type { CronJob } from "../../../packages/gateway/src/cron/types.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { registerHomeUtilityRoutes } from "../../../packages/gateway/src/server/home-utility-routes.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

// Outcome: Studio lists a schedule's real runs, runs one now, and turns failure notices on and off.
// Faults detected: runs readable without a principal, unchecked ids or bodies, a second run-now
// while one is going, run history outliving a deleted schedule, provider text in error bodies, and
// the existing Settings clients losing the job shape they read.

const OWNER = "owner_a";

let homePath: string;
let db: Kysely<CronRunDatabase>;
let runs: CronRunRepository;
let service: CronService;
let runner: CronJobRunner;
let release: (() => void) | null;
let dispatches: number;

function job(overrides: Partial<CronJob> = {}): CronJob {
  return {
    id: "job-1", name: "Morning brief", message: "Summarize my inbox",
    schedule: { type: "cron", cron: "0 9 * * *" }, createdAt: "2026-12-01T00:00:00.000Z",
    runAs: { kind: "agent", label: "Matrix", project: null }, ...overrides,
  };
}

function mount(options: { authReady?: boolean; withRuns?: boolean } = {}): Hono {
  const app = new Hono();
  app.use("*", async (c, next) => {
    if (options.authReady !== false) {
      markAuthContextReady(c);
      setPlatformVerifiedPrincipal(c, OWNER);
    }
    await next();
  });
  registerHomeUtilityRoutes({
    app, homePath,
    conversations: {} as never, canvasService: null, dispatcher: { db: {} } as never,
    cronService: service, channelManager: { status: () => ({}) } as never, interactionLogger: {} as never,
    broadcast: vi.fn(), logBestEffortFailure: vi.fn(),
    ...(options.withRuns === false ? {} : { cronRuns: { ownerId: OWNER, runs, runner } }),
  });
  return app;
}

function send(app: Hono, method: string, path: string, body?: unknown): Promise<Response> {
  return Promise.resolve(app.request(path, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  }));
}

beforeEach(async () => {
  homePath = resolve(mkdtempSync(join(tmpdir(), "cron-run-routes-")));
  mkdirSync(join(homePath, "system"), { recursive: true });
  const pglite = await createTestPGlite();
  db = new Kysely<CronRunDatabase>({ dialect: pglite.dialect });
  await bootstrapCronRunDatabase(db);
  runs = createCronRunRepository(db);
  release = null;
  dispatches = 0;
  runner = createCronJobRunner({
    ownerId: OWNER, runs,
    dispatcher: {
      dispatch: async (_message, _session, onEvent) => {
        dispatches += 1;
        await onEvent({ type: "init", sessionId: "sess-1" } as KernelEvent);
        await new Promise<void>((done) => { release = done; });
        await onEvent({ type: "text", text: "Inbox is clear" } as KernelEvent);
      },
    },
    channelManager: { send: vi.fn(async () => undefined) },
    logBestEffortFailure: vi.fn(),
  });
  const store = createCronStore(join(homePath, "system", "cron.json"));
  store.save([job(), job({ id: "reminder", target: { channel: "push", chatId: "owner" } })]);
  service = createCronService({ store, onTrigger: vi.fn() });
}, 30_000);

afterEach(async () => {
  release?.();
  runner.stop();
  service.stop();
  await db.destroy();
  rmSync(homePath, { recursive: true, force: true });
});

describe("cron run routes", () => {
  it("serves the guarded list and history only for the exact owner machine and slot", async () => {
    vi.stubEnv("MATRIX_MACHINE_ID", "machine-current");
    vi.stubEnv("MATRIX_RUNTIME_SLOT", "owned-laptop");
    try {
      const app = mount();
      const target = { ownerId: OWNER, machineId: "machine-current", runtimeSlot: "owned-laptop" };
      const headers = (change = {}) => ({ [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader({ ...target, ...change }) });
      const list = "/api/cron/for-computer";
      const history = "/api/cron/job-1/runs-for-computer";
      expect(await (await app.request(list, { headers: headers() })).json()).toEqual(expect.arrayContaining([expect.objectContaining({ id: "job-1" })]));
      expect(await (await app.request(history, { headers: headers() })).json()).toEqual({ runs: [] });
      for (const path of [list, history]) {
        expect((await app.request(path)).status).toBe(400);
        for (const mismatch of [{ machineId: "machine-replaced" }, { runtimeSlot: "primary" }, { ownerId: "other-owner" }]) {
          expect((await app.request(path, { headers: headers(mismatch) })).status).toBe(409);
        }
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("runs a job now, refuses a second run while it goes, and lists the run when it settles", async () => {
    const app = mount();
    const started = await send(app, "POST", "/api/cron/job-1/run");
    expect(started.status).toBe(202);
    const { run } = CronRunStartResponseSchema.parse(await started.json());
    expect(run).toMatchObject({ scheduleId: "job-1", status: "running", durationMs: null, exitCode: null, chatId: null });

    const again = await send(app, "POST", "/api/cron/job-1/run");
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "This schedule is already running" });

    await vi.waitFor(() => expect(release).not.toBeNull());
    release!();
    await vi.waitFor(async () => {
      const listed = CronRunListResponseSchema.parse(await (await app.request("/api/cron/job-1/runs")).json());
      expect(listed.runs).toEqual([expect.objectContaining({ runId: run.runId, status: "succeeded", summary: "Inbox is clear", open: "chat" })]);
    });
    expect(dispatches).toBe(1);
  });

  it("answers 404 for a job that does not exist and 409 for a reminder with a channel target", async () => {
    const app = mount();
    expect((await send(app, "POST", "/api/cron/missing/run")).status).toBe(404);
    const reminder = await send(app, "POST", "/api/cron/reminder/run");
    expect(reminder.status).toBe(409);
    expect(dispatches).toBe(0);
  });

  it("rejects ids that are not job ids", async () => {
    const app = mount();
    expect((await app.request("/api/cron/bad%20id/runs")).status).toBe(400);
    expect((await send(app, "POST", "/api/cron/bad%20id/run")).status).toBe(400);
  });

  it("refuses a run-now body over the limit", async () => {
    const app = mount();
    const response = await send(app, "POST", "/api/cron/job-1/run", { pad: "x".repeat(8 * 1024) });
    expect(response.status).toBe(413);
    expect(dispatches).toBe(0);
  });

  it("answers 503 without a run history store", async () => {
    const app = mount({ withRuns: false });
    expect((await app.request("/api/cron/job-1/runs")).status).toBe(503);
    expect((await send(app, "POST", "/api/cron/job-1/run")).status).toBe(503);
  });

  it("answers a generic 500 when the request principal is not set up", async () => {
    const app = mount({ authReady: false });
    const response = await app.request("/api/cron/job-1/runs");
    expect(response.status).toBe(500);
    expect(Object.keys(await response.json() as object)).toEqual(["error"]);
  });

  it("lists each job with its latest run and keeps the job shape Settings reads", async () => {
    const app = mount();
    await runs.skip({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", summary: "Skipped", failureCode: "overlap", now: new Date("2026-12-10T09:00:00Z") });
    const listed = await (await app.request("/api/cron")).json() as Array<CronJob & { lastRun?: unknown }>;
    expect(listed.map((entry) => entry.id)).toEqual(["job-1", "reminder"]);
    expect(listed[0]).toMatchObject({ id: "job-1", name: "Morning brief", message: "Summarize my inbox", lastRun: { status: "skipped", scheduleId: "job-1" } });
    expect(listed[1]).not.toHaveProperty("lastRun");
  });

  it("creates jobs with notify on by default and keeps runAs display metadata", async () => {
    const app = mount();
    const plain = await (await send(app, "POST", "/api/cron", { name: "a", message: "m", schedule: { type: "interval", intervalMs: 60_000 } })).json() as CronJob;
    expect(plain).toMatchObject({ notify: true, runAs: { kind: "agent", label: "Matrix", project: null } });
    const reminder = await (await send(app, "POST", "/api/cron", {
      name: "r", message: "Stand up", schedule: { type: "interval", intervalMs: 60_000 }, target: { channel: "push", chatId: "owner" },
    })).json() as CronJob;
    expect(reminder).not.toHaveProperty("runAs");
    // Agent runs are paid turns: no agent job fires more than once a minute; reminders may.
    expect((await send(app, "POST", "/api/cron", { name: "s", message: "m", schedule: { type: "interval", intervalMs: 5_000 } })).status).toBe(400);
    expect((await send(app, "POST", "/api/cron", { name: "s", message: "m", schedule: { type: "cron", cron: "* * * * * *" } })).status).toBe(400);
    expect((await send(app, "POST", "/api/cron", {
      name: "s", message: "m", schedule: { type: "interval", intervalMs: 5_000 }, target: { channel: "push", chatId: "owner" },
    })).status).toBe(201);
    const created = await send(app, "POST", "/api/cron", {
      name: "b", message: "m", schedule: { type: "interval", intervalMs: 60_000 },
      notify: false, runAs: { kind: "agent", label: "Matrix", project: "matrix-os" },
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ notify: false, runAs: { kind: "agent", label: "Matrix", project: "matrix-os" } });
    const badRunAs = await send(app, "POST", "/api/cron", {
      name: "c", message: "m", schedule: { type: "interval", intervalMs: 60_000 }, runAs: { kind: "robot", label: "x", project: null },
    });
    expect(badRunAs.status).toBe(400);
  });

  it("turns failure notices off and on through PATCH, alone or with pause", async () => {
    const app = mount();
    const off = await send(app, "PATCH", "/api/cron/job-1", { notify: false });
    expect(off.status).toBe(200);
    expect(await off.json()).toMatchObject({ id: "job-1", notify: false });
    const both = await send(app, "PATCH", "/api/cron/job-1", { notify: true, paused: true });
    expect(await both.json()).toMatchObject({ id: "job-1", notify: true, paused: true });
    expect((await send(app, "PATCH", "/api/cron/job-1", {})).status).toBe(400);
    expect((await send(app, "PATCH", "/api/cron/missing", { notify: false })).status).toBe(404);
  });

  it("deletes a job's run history with the job", async () => {
    const app = mount();
    await runs.skip({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", summary: "Skipped", failureCode: "overlap" });
    expect((await send(app, "DELETE", "/api/cron/job-1")).status).toBe(200);
    expect(await runs.list({ ownerId: OWNER, jobId: "job-1", limit: 10 })).toEqual([]);
  });
});
