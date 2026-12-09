import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Hono } from "hono";
import { createCronStore, type CronStore } from "../../packages/gateway/src/cron/store.js";
import { createCronService, type CronService } from "../../packages/gateway/src/cron/service.js";
import type { CronJob } from "../../packages/gateway/src/cron/types.js";
import { registerHomeUtilityRoutes } from "../../packages/gateway/src/server/home-utility-routes.js";

// Outcome: a person can pick the time zone a schedule runs in and switch a schedule
// off and on from Studio's Schedules page. Faults detected: cron expressions running in
// the server's zone, paused jobs still firing or counted as the next run, a resumed job
// replaying everything it skipped while off, and unchecked bodies reaching the scheduler.

function makeJob(overrides: Partial<CronJob> = {}): CronJob {
  return {
    id: "job",
    name: "test-job",
    message: "Hello from cron",
    schedule: { type: "cron", cron: "0 * * * *" },
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function triggersFor(onTrigger: ReturnType<typeof vi.fn>, id: string): number {
  return onTrigger.mock.calls.filter(([job]) => (job as CronJob).id === id).length;
}

let homePath: string;
let storePath: string;
let store: CronStore;
let service: CronService;
let onTrigger: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  homePath = resolve(mkdtempSync(join(tmpdir(), "cron-tz-pause-")));
  mkdirSync(join(homePath, "system"), { recursive: true });
  storePath = join(homePath, "system", "cron.json");
  onTrigger = vi.fn();
});

afterEach(async () => {
  service?.stop();
  vi.useRealTimers();
  // Let pending run-time flushes settle before the directory goes away.
  await new Promise((done) => setTimeout(done, 20));
  rmSync(homePath, { recursive: true, force: true });
});

function startWith(jobs: CronJob[]): void {
  createCronStore(storePath).save(jobs);
  store = createCronStore(storePath);
  service = createCronService({ store, onTrigger });
  service.start();
}

function restart(): void {
  service.stop();
  store = createCronStore(storePath);
  service = createCronService({ store, onTrigger });
  service.start();
}

function storedJobs(): CronJob[] {
  return JSON.parse(readFileSync(storePath, "utf-8")) as CronJob[];
}

describe("cron schedules with a time zone", () => {
  it("fires at the zone's wall time and reports that as the next run", async () => {
    vi.setSystemTime(new Date("2026-12-09T13:00:00.000Z")); // 08:00 in New York
    startWith([makeJob({ schedule: { type: "cron", cron: "0 9 * * *", timezone: "America/New_York" } })]);

    expect(service.nextRunAt()?.toISOString()).toBe("2026-12-09T14:00:00.000Z");
    await vi.advanceTimersByTimeAsync(59 * 60_000);
    expect(onTrigger).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(onTrigger).toHaveBeenCalledTimes(1);
  });

  it("catches up a missed occurrence by the zone's calendar, not the server's", () => {
    vi.setSystemTime(new Date("2026-12-09T15:00:00.000Z"));
    startWith([
      // Ran at 09:00 New York yesterday; today's 09:00 New York (14:00Z) was missed.
      makeJob({
        id: "missed",
        schedule: { type: "cron", cron: "0 9 * * *", timezone: "America/New_York" },
        lastRunAt: "2026-12-08T14:00:00.010Z",
      }),
      // Ran at 09:00 Tokyo today (00:00Z); the next 09:00 Tokyo is tomorrow.
      makeJob({
        id: "on-time",
        schedule: { type: "cron", cron: "0 9 * * *", timezone: "Asia/Tokyo" },
        lastRunAt: "2026-12-09T00:00:00.010Z",
      }),
    ]);
    expect(triggersFor(onTrigger, "missed")).toBe(1);
    expect(triggersFor(onTrigger, "on-time")).toBe(0);
  });

  it("does not catch up an occurrence that has not yet come in the job's zone", () => {
    vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z")); // 07:00 in New York
    startWith([makeJob({
      schedule: { type: "cron", cron: "0 9 * * *", timezone: "America/New_York" },
      lastRunAt: "2026-12-08T14:00:00.010Z",
    })]);
    expect(onTrigger).not.toHaveBeenCalled();
  });

  it("skips a stored job whose time zone is not a real zone instead of crashing", () => {
    vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
    startWith([makeJob({ schedule: { type: "cron", cron: "* * * * *", timezone: "Mars/Olympus_Mons" } })]);
    expect(service.listJobs()).toHaveLength(1);
    expect(service.nextRunAt()).toBeNull();
  });

  it("keeps jobs saved before time zones and pausing existed exactly as stored", () => {
    vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
    const legacy = makeJob({ id: "legacy", schedule: { type: "cron", cron: "*/5 * * * *" } });
    startWith([legacy]);
    expect(service.nextRunAt()?.toISOString()).toBe("2026-12-09T12:05:00.000Z");
    service.addJob(makeJob({ id: "other", schedule: { type: "interval", intervalMs: 60_000 } }));
    expect(storedJobs().find((job) => job.id === "legacy")).toEqual(legacy);
  });
});

describe("pausing cron jobs", () => {
  it("lists a paused job but never schedules it or counts it as the next run", async () => {
    vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
    startWith([
      makeJob({ id: "cron", schedule: { type: "cron", cron: "*/5 * * * *" }, paused: true }),
      makeJob({ id: "interval", schedule: { type: "interval", intervalMs: 60_000 }, paused: true }),
      makeJob({ id: "once", schedule: { type: "once", at: "2026-12-09T12:10:00.000Z" }, paused: true }),
    ]);
    expect(service.listJobs().map((job) => job.id)).toEqual(["cron", "interval", "once"]);
    expect(service.nextRunAt()).toBeNull();
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(onTrigger).not.toHaveBeenCalled();
    expect(service.listJobs()).toHaveLength(3);
  });

  it("does not catch up a paused job's missed occurrences on start", () => {
    vi.setSystemTime(new Date("2026-12-09T12:30:00.000Z"));
    startWith([
      makeJob({ id: "cron", lastRunAt: "2026-12-09T09:00:00.010Z", paused: true }),
      makeJob({
        id: "interval",
        schedule: { type: "interval", intervalMs: 60_000 },
        lastRunAt: "2026-12-09T09:00:00.010Z",
        paused: true,
      }),
    ]);
    expect(onTrigger).not.toHaveBeenCalled();
  });

  it("does not run a paused job when the clock jumps after a resume from sleep", async () => {
    vi.setSystemTime(new Date("2026-12-09T12:00:30.000Z"));
    startWith([makeJob({ paused: true })]);
    vi.setSystemTime(new Date("2026-12-09T15:10:00.000Z"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onTrigger).not.toHaveBeenCalled();
    expect(service.nextRunAt()).toBeNull();
  });

  it("pausing a running job stops it and persists the switch", async () => {
    vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
    startWith([makeJob({ id: "j1", schedule: { type: "interval", intervalMs: 60_000 } })]);
    const result = service.setPaused("j1", true);
    expect(result).toMatchObject({ status: "updated", job: { id: "j1", paused: true } });
    expect(service.nextRunAt()).toBeNull();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(onTrigger).not.toHaveBeenCalled();
    expect(storedJobs()[0]).toMatchObject({ id: "j1", paused: true });
    expect(service.listJobs()[0]).toMatchObject({ id: "j1", paused: true });
  });

  it("resuming a cron job skips the occurrences of the paused window, also across a restart", async () => {
    vi.setSystemTime(new Date("2026-12-09T12:00:30.000Z"));
    startWith([makeJob({ id: "hourly", lastRunAt: "2026-12-09T12:00:00.010Z" })]);
    service.setPaused("hourly", true);
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000 + 29 * 60_000); // 15:29:30
    expect(onTrigger).not.toHaveBeenCalled();

    const result = service.setPaused("hourly", false);
    expect(result).toMatchObject({ status: "updated", job: { id: "hourly", paused: false } });
    expect(service.nextRunAt()?.toISOString()).toBe("2026-12-09T16:00:00.000Z");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onTrigger).not.toHaveBeenCalled();

    restart();
    expect(onTrigger).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(29 * 60_000 + 31_000); // just past 16:00
    expect(triggersFor(onTrigger, "hourly")).toBe(1);
  });

  it("resuming an interval job starts a fresh interval from the resume time", async () => {
    vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
    startWith([makeJob({ id: "every-hour", schedule: { type: "interval", intervalMs: 60 * 60_000 } })]);
    service.setPaused("every-hour", true);
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000);
    service.setPaused("every-hour", false); // 15:00
    expect(service.nextRunAt()?.toISOString()).toBe("2026-12-09T16:00:00.000Z");
    restart();
    expect(onTrigger).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60 * 60_000 - 1);
    expect(onTrigger).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(triggersFor(onTrigger, "every-hour")).toBe(1);
  });

  it("refuses to resume a one-shot whose time passed while it was paused", async () => {
    vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
    startWith([makeJob({ id: "reminder", schedule: { type: "once", at: "2026-12-09T12:10:00.000Z" } })]);
    service.setPaused("reminder", true);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(service.setPaused("reminder", false)).toEqual({ status: "expired" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onTrigger).not.toHaveBeenCalled();
    expect(service.listJobs()[0]).toMatchObject({ id: "reminder", paused: true });
  });

  it("reports a missing job", () => {
    startWith([]);
    expect(service.setPaused("missing", true)).toEqual({ status: "not_found" });
  });
});

describe("cron routes", () => {
  function mount(jobs: CronJob[] = []): Hono {
    vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
    startWith(jobs);
    const app = new Hono();
    registerHomeUtilityRoutes({
      app,
      homePath,
      conversations: {} as never,
      canvasService: null,
      dispatcher: { db: {} } as never,
      cronService: service,
      channelManager: { status: () => ({}) } as never,
      interactionLogger: {} as never,
      broadcast: vi.fn(),
      logBestEffortFailure: vi.fn(),
    });
    return app;
  }

  function send(app: Hono, method: string, path: string, body: unknown): Promise<Response> {
    return Promise.resolve(app.request(path, {
      method,
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }));
  }

  async function expectGenericRejection(response: Response): Promise<void> {
    expect(response.status).toBe(400);
    const body = await response.json() as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["error"]);
    expect(typeof body.error).toBe("string");
    expect(String(body.error)).not.toMatch(/zod|issues|expected|received|path/i);
  }

  it("creates a cron schedule in a time zone and lists it", async () => {
    const app = mount();
    const response = await send(app, "POST", "/api/cron", {
      name: "Morning brief",
      message: "Summarize my inbox",
      schedule: { type: "cron", cron: "0 9 * * 1-5", timezone: "Europe/Berlin" },
      target: { channel: "telegram", chatId: "42" },
    });
    expect(response.status).toBe(201);
    const job = await response.json() as CronJob;
    expect(job).toMatchObject({
      name: "Morning brief",
      message: "Summarize my inbox",
      schedule: { type: "cron", cron: "0 9 * * 1-5", timezone: "Europe/Berlin" },
      target: { channel: "telegram", chatId: "42" },
    });
    expect(job).not.toHaveProperty("paused");
    expect(typeof job.id).toBe("string");
    const listed = await (await app.request("/api/cron")).json() as CronJob[];
    expect(listed).toEqual([job]);
    // 09:00 Berlin on Wednesday 2026-12-09 is 08:00Z, already passed; next is Thursday.
    expect(service.nextRunAt()?.toISOString()).toBe("2026-12-10T08:00:00.000Z");
  });

  it("keeps accepting the schedules it accepted before", async () => {
    const app = mount();
    const bodies = [
      { name: "a", message: "m", schedule: { type: "interval", intervalMs: 60_000 } },
      { name: "b", message: "m", schedule: { type: "cron", cron: "*/15 * * * *" } },
      { name: "c", message: "m", schedule: { type: "once", at: "2026-12-10T09:00:00.000Z" } },
      { name: "d", message: "m", schedule: { type: "once", at: "2026-12-10T09:00:00Z" }, target: { channel: "push", chatId: "owner" } },
    ];
    for (const body of bodies) {
      const response = await send(app, "POST", "/api/cron", body);
      expect(response.status).toBe(201);
    }
    expect(service.listJobs().map((job) => job.name)).toEqual(["a", "b", "c", "d"]);
  });

  it.each([
    ["an unknown time zone", { schedule: { type: "cron", cron: "0 9 * * *", timezone: "Mars/Olympus_Mons" } }],
    ["an over-long time zone", { schedule: { type: "cron", cron: "0 9 * * *", timezone: `Europe/${"A".repeat(60)}` } }],
    ["a time zone on an interval", { schedule: { type: "interval", intervalMs: 60_000, timezone: "UTC" } }],
    ["an invalid cron expression", { schedule: { type: "cron", cron: "every morning" } }],
    ["an unknown schedule type", { schedule: { type: "weekly", day: "mon" } }],
    ["a zero interval", { schedule: { type: "interval", intervalMs: 0 } }],
    ["an unparseable one-shot time", { schedule: { type: "once", at: "tomorrow-ish" } }],
    ["a missing name", { name: undefined }],
    ["an empty message", { message: "" }],
    ["an unknown field", { paused: true }],
    ["an unknown target channel", { target: { channel: "fax", chatId: "1" } }],
  ])("rejects a create body with %s", async (_label, patch) => {
    const app = mount();
    const body = {
      name: "n",
      message: "m",
      schedule: { type: "cron", cron: "0 9 * * *" },
      ...patch,
    };
    await expectGenericRejection(await send(app, "POST", "/api/cron", body));
    expect(service.listJobs()).toEqual([]);
  });

  it("rejects a create body that is not JSON", async () => {
    const app = mount();
    await expectGenericRejection(await send(app, "POST", "/api/cron", "{not json"));
    expect(service.listJobs()).toEqual([]);
  });

  it("pauses and resumes a job through PATCH", async () => {
    const app = mount([makeJob({ id: "j1", schedule: { type: "cron", cron: "*/5 * * * *" } })]);
    const paused = await send(app, "PATCH", "/api/cron/j1", { paused: true });
    expect(paused.status).toBe(200);
    expect(await paused.json()).toMatchObject({ id: "j1", paused: true });
    expect(service.nextRunAt()).toBeNull();
    const listed = await (await app.request("/api/cron")).json() as CronJob[];
    expect(listed[0]).toMatchObject({ id: "j1", paused: true });

    const resumed = await send(app, "PATCH", "/api/cron/j1", { paused: false });
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({ id: "j1", paused: false });
    expect(service.nextRunAt()?.toISOString()).toBe("2026-12-09T12:05:00.000Z");
  });

  it("returns 404 when patching a missing job", async () => {
    const app = mount();
    const response = await send(app, "PATCH", "/api/cron/missing", { paused: true });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Not found" });
  });

  it("returns 409 when resuming a one-shot whose time already passed", async () => {
    const app = mount([makeJob({ id: "r1", schedule: { type: "once", at: "2026-12-09T12:10:00.000Z" }, paused: true })]);
    vi.setSystemTime(new Date("2026-12-09T12:20:00.000Z"));
    const response = await send(app, "PATCH", "/api/cron/r1", { paused: false });
    expect(response.status).toBe(409);
    expect(Object.keys(await response.json() as object)).toEqual(["error"]);
  });

  it.each([
    ["a non-boolean paused", { paused: "yes" }],
    ["no paused field", {}],
    ["another field", { paused: true, name: "renamed" }],
    ["not JSON", "{oops"],
  ])("rejects a PATCH body with %s", async (_label, body) => {
    const app = mount([makeJob({ id: "j1" })]);
    await expectGenericRejection(await send(app, "PATCH", "/api/cron/j1", body));
    expect(service.listJobs()[0]).not.toHaveProperty("paused");
  });

  it("rejects a PATCH for an id that is not a job id", async () => {
    const app = mount([makeJob({ id: "j1" })]);
    await expectGenericRejection(await send(app, "PATCH", `/api/cron/${"x".repeat(200)}`, { paused: true }));
  });
});
