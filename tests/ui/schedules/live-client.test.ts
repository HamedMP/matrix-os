// Outcome: Studio Schedules (3e.2–3e.4) shows the owner's real schedules: bot routines from WS-4's
// /api/bot-routines (with their own time zone, pause and fire history) and gateway cron jobs (/api/cron),
// and New schedule (3e.3) creates a gateway cron job in the chosen time zone.
// Faults detected: routine fields mapped wrong (timing, pause state, next run, last fire outcome), archived
// routines shown, a run without its routine's chat, a stale switch that overwrites someone else's change instead
// of reporting the conflict, one failing source hiding the other, cron jobs offered a switch they can't honour,
// a created job without its zone, and raw gateway errors reaching the page.
import { describe, expect, it, vi } from "vitest";
import { createStudioScheduleGateway } from "@matrix-os/client";
import { BotRoutineCenterResponseSchema, BotRoutineDetailResponseSchema } from "@matrix-os/contracts";
import { ScheduleConflictError } from "@matrix-os/contracts/schedules";
import { createLiveScheduleClient } from "../../../packages/ui/src/schedules/live-client.js";

const HEX = "0123456789abcdef01234567";
const routine = (n: number, patch: Record<string, unknown> = {}) => ({
  routineId: `rt_${HEX.slice(0, 23)}${n}`, botId: "bot_abcdef12", chatId: `chat_routine${n}`,
  proposal: {
    name: n === 1 ? "Weekday repo audit" : "Morning brief", prompt: "Check dependencies and list risky PRs.",
    schedule: n === 1 ? { kind: "cron", expr: "0 9 * * 1-5", tz: "Europe/Berlin" } : { kind: "cron", expr: "30 7 * * *", tz: "Europe/Berlin" },
    selection: { instanceId: "matrix_chatgpt_plan", model: "gpt-5" }, authorizedEffects: ["read"],
  },
  computerId: null, status: "active", revision: 3, nextFireAt: "2026-12-10T08:00:00.000Z",
  requiresReview: false, targetAvailable: true, sourceAvailable: true,
  lastFire: {
    fireId: `fire_${HEX.slice(0, 23)}${n}`, taskId: `task_${HEX.slice(0, 23)}${n}`, scheduledFor: "2026-12-09T08:00:00.000Z",
    status: n === 1 ? "completed" : "failed", attempts: 1, failureCode: n === 1 ? null : "model_unavailable", updatedAt: "2026-12-09T08:03:00.000Z",
  },
  ...patch,
});
const center = (items: unknown[]) => BotRoutineCenterResponseSchema.parse({ items, pending: [], nextCursor: null });
const AUDIT_ID = routine(1).routineId;
const cronJob = { id: "1b4e28ba-2fa1-11d2-883f-0016d3cca427", name: "Nightly soak test", message: "Run the soak suite.", schedule: { type: "cron", cron: "0 2 * * *" }, createdAt: "2026-12-01T10:00:00.000Z", lastRunAt: "2026-12-09T01:00:00.000Z" };

function gateway(routes: Record<string, (init: RequestInit | undefined) => Response | Promise<Response>>) {
  const calls: { path: string; init?: RequestInit }[] = [];
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    calls.push({ path, init });
    const key = `${init?.method ?? "GET"} ${path.split("?")[0]}`;
    const handler = routes[key];
    if (!handler) return new Response(JSON.stringify({ code: "not_found" }), { status: 404 });
    return handler(init);
  });
  return { request, calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const computer = { computerId: "local", label: "Main computer", kind: "matrix" as const, online: true, alwaysOn: true };

describe("live schedule client", () => {
  it("maps bot routines and cron jobs into the shared schedule model, skipping archived routines", async () => {
    const { request } = gateway({
      "GET /api/bot-routines": () => json(center([routine(1), routine(2, { status: "paused" }), routine(3, { status: "archived" })])),
      "GET /api/cron": () => json([cronJob]),
    });
    const { items } = await createLiveScheduleClient({ gateway: createStudioScheduleGateway(request), computer, now: () => new Date("2026-12-09T09:02:30+01:00") }).list();
    expect(items.map((s) => s.name)).toEqual(["Weekday repo audit", "Morning brief", "Nightly soak test"]);
    const [audit, brief, soak] = items;
    expect(audit).toMatchObject({ trigger: { kind: "cron", expr: "0 9 * * 1-5", tz: "Europe/Berlin" }, enabled: true, revision: 3, nextAt: "2026-12-10T08:00:00.000Z", runsOn: { label: "Main computer" } });
    expect(audit!.lastRun).toMatchObject({ status: "succeeded", durationMs: 180_000, chatId: "chat_routine1" });
    expect(brief).toMatchObject({ enabled: false });
    expect(brief!.lastRun).toMatchObject({ status: "failed", summary: "Failed: model unavailable", open: "logs", chatId: "chat_routine2" });
    expect(soak).toMatchObject({ trigger: { kind: "cron", expr: "0 2 * * *" }, enabled: true, pausable: true, target: { label: "Matrix" }, nextAt: "2026-12-10T02:00:00.000Z" });
    // A gateway without run history (before spec 2796) only knows the job fired, not what it did.
    expect(soak!.lastRun).toMatchObject({ startedAt: "2026-12-09T01:00:00.000Z", summary: "Fired, no run details" });
  });

  it("shows a cron job's real last run, notify switch, display target, and a reminder as sent", async () => {
    const lastRun = { runId: "cr_0123456789abcdef0123456789abcdef", scheduleId: cronJob.id, startedAt: "2026-12-09T01:00:00.000Z", durationMs: 42_000, status: "failed", summary: "Failed: timed out", exitCode: null, open: "logs", chatId: null };
    const reminder = { ...cronJob, id: "reminder-1", name: "Stand up", target: { channel: "push", chatId: "owner" }, notify: true };
    const { request } = gateway({
      "GET /api/bot-routines": () => json(center([])),
      "GET /api/cron": () => json([{ ...cronJob, lastRun, notify: false, runAs: { kind: "agent", label: "Matrix", project: "matrix-os" } }, reminder]),
    });
    const [soak, standUp] = (await createLiveScheduleClient({ gateway: createStudioScheduleGateway(request), computer }).list()).items;
    expect(soak).toMatchObject({ notify: false, target: { kind: "agent", label: "Matrix", project: "matrix-os" } });
    expect(soak!.lastRun).toMatchObject({ runId: lastRun.runId, status: "failed", summary: "Failed: timed out", durationMs: 42_000, open: "logs", computer: { computerId: "local" } });
    expect(standUp!.lastRun).toMatchObject({ status: "succeeded", summary: "Reminder sent" });
  });

  it("lists a cron job's recorded runs and falls back to its last run on an older gateway", async () => {
    const run = (i: number, status: string) => ({ runId: `cr_${"0".repeat(31)}${i}`, scheduleId: cronJob.id, startedAt: `2026-12-0${i}T01:00:00.000Z`, durationMs: status === "running" ? null : 5_000, status, summary: status === "running" ? "Running" : "Done", exitCode: null, open: "chat", chatId: null });
    const listed = { ...cronJob, lastRun: run(8, "running") };
    const { request, calls } = gateway({
      "GET /api/bot-routines": () => json(center([])),
      "GET /api/cron": () => json([listed]),
      [`GET /api/cron/${cronJob.id}/runs`]: () => json({ runs: [run(8, "running"), run(7, "succeeded")] }),
    });
    const { items } = await createLiveScheduleClient({ gateway: createStudioScheduleGateway(request), computer }).runs();
    expect(items.map((r) => [r.scheduleName, r.status, r.startedAt])).toEqual([
      ["Nightly soak test", "running", "2026-12-08T01:00:00.000Z"],
      ["Nightly soak test", "succeeded", "2026-12-07T01:00:00.000Z"],
    ]);
    expect(calls.some((c) => c.path === `/api/cron/${cronJob.id}/runs`)).toBe(true);

    const older = gateway({ "GET /api/bot-routines": () => json(center([])), "GET /api/cron": () => json([listed]) });
    const fallback = await createLiveScheduleClient({ gateway: createStudioScheduleGateway(older.request), computer }).runs();
    expect(fallback.items.map((r) => r.runId)).toEqual([run(8, "running").runId]);
  });

  it("runs a cron job now and explains why it can't", async () => {
    const started = { runId: "cr_0123456789abcdef0123456789abcdef", scheduleId: cronJob.id, startedAt: "2026-12-09T10:00:00.000Z", durationMs: null, status: "running", summary: "Running", exitCode: null, open: "chat", chatId: null };
    let answer: Response = json({ run: started }, 202);
    const { request } = gateway({
      "GET /api/cron": () => json([cronJob]),
      [`POST /api/cron/${cronJob.id}/run`]: () => answer,
    });
    const client = createLiveScheduleClient({ gateway: createStudioScheduleGateway(request), computer });
    expect(await client.runNow!(cronJob.id)).toMatchObject({ runId: started.runId, scheduleName: "Nightly soak test", status: "running", computer: { computerId: "local" } });
    answer = json({ error: "This schedule is already running" }, 409);
    await expect(client.runNow!(cronJob.id)).rejects.toThrow("This schedule is already running.");
    answer = json({ error: "pg: relation missing at /srv" }, 500);
    await expect(client.runNow!(cronJob.id)).rejects.toThrow("Schedules are unavailable right now.");
    await expect(client.runNow!(AUDIT_ID)).rejects.toThrow("Run now isn't available for this schedule yet.");
  });

  it("sends notify and the project only when they differ from the defaults", async () => {
    let posted: unknown;
    const { request } = gateway({ "POST /api/cron": (init) => { posted = JSON.parse(String(init?.body)); return json({ ...cronJob, notify: false }, 201); } });
    const client = createLiveScheduleClient({ gateway: createStudioScheduleGateway(request), computer });
    await client.create({ name: "Nightly soak test", prompt: "Run the soak suite.", trigger: { kind: "interval", everyMs: 3_600_000 }, project: "matrix-os", computerId: "local", agent: "matrix", notify: false });
    expect(posted).toEqual({
      name: "Nightly soak test", message: "Run the soak suite.", schedule: { type: "interval", intervalMs: 3_600_000 },
      notify: false, runAs: { kind: "agent", label: "Matrix", project: "matrix-os" },
    });
  });

  it("still lists one source when the other is down", async () => {
    const { request } = gateway({ "GET /api/bot-routines": () => json({ code: "unavailable" }, 503), "GET /api/cron": () => json([cronJob]) });
    expect((await createLiveScheduleClient({ gateway: createStudioScheduleGateway(request), computer }).list()).items.map((s) => s.name)).toEqual(["Nightly soak test"]);
  });

  it("fails with generic copy when every source is down", async () => {
    const { request } = gateway({ "GET /api/bot-routines": () => json({ message: "pg: relation missing at /srv" }, 500), "GET /api/cron": () => json({}, 500) });
    await expect(createLiveScheduleClient({ gateway: createStudioScheduleGateway(request), computer }).list()).rejects.toThrow("Schedules are unavailable right now.");
  });

  it("pauses a routine on its revision and reports someone else's newer change as a conflict", async () => {
    let controlBody: unknown;
    const { request } = gateway({
      [`POST /api/bot-routines/${AUDIT_ID}/control`]: (init) => { controlBody = JSON.parse(String(init?.body)); return json({ code: "conflict" }, 409); },
      [`GET /api/bot-routines/${AUDIT_ID}`]: () => json(BotRoutineDetailResponseSchema.parse({ routine: routine(1, { status: "paused", revision: 5 }), history: [] })),
    });
    const client = createLiveScheduleClient({ gateway: createStudioScheduleGateway(request), computer });
    const failure = await client.setEnabled(AUDIT_ID, { enabled: false, baseRevision: 3 }).catch((e: unknown) => e);
    expect(controlBody).toEqual({ status: "paused", baseRevision: 3 });
    expect(failure).toBeInstanceOf(ScheduleConflictError);
    expect((failure as ScheduleConflictError).current).toMatchObject({ enabled: false, revision: 5 });
  });

  it("lists recent runs from routine fire history, newest first, each tied to its routine and chat", async () => {
    const fire = (i: number, status: string) => ({ fireId: `fire_${HEX.slice(0, 22)}9${i}`, taskId: `task_${HEX.slice(0, 22)}9${i}`, scheduledFor: `2026-12-0${i}T08:00:00.000Z`, status, attempts: 1, failureCode: null, updatedAt: `2026-12-0${i}T08:00:40.000Z` });
    const { request } = gateway({
      "GET /api/bot-routines": () => json(center([routine(1)])),
      "GET /api/cron": () => json([]),
      [`GET /api/bot-routines/${AUDIT_ID}`]: () => json(BotRoutineDetailResponseSchema.parse({ routine: routine(1), history: [fire(7, "completed"), fire(8, "dispatched")] })),
    });
    const { items } = await createLiveScheduleClient({ gateway: createStudioScheduleGateway(request), computer }).runs();
    expect(items.map((r) => [r.scheduleName, r.status, r.startedAt])).toEqual([
      ["Weekday repo audit", "running", "2026-12-08T08:00:00.000Z"],
      ["Weekday repo audit", "succeeded", "2026-12-07T08:00:00.000Z"],
    ]);
    expect(items[1]).toMatchObject({ scheduleId: AUDIT_ID, durationMs: 40_000, chatId: "chat_routine1", open: "chat" });
  });

  it("reads a cron job's zone and pause state, and pauses it through PATCH", async () => {
    let patched: unknown;
    const paused = { ...cronJob, schedule: { type: "cron", cron: "0 2 * * *", timezone: "Europe/Berlin" }, paused: true };
    const { request } = gateway({
      "GET /api/bot-routines": () => json(center([])),
      "GET /api/cron": () => json([paused]),
      [`PATCH /api/cron/${cronJob.id}`]: (init) => { patched = JSON.parse(String(init?.body)); return json({ ...paused, paused: false, resumedAt: "2026-12-09T20:20:00.000Z" }); },
    });
    const client = createLiveScheduleClient({ gateway: createStudioScheduleGateway(request), computer });
    const [soak] = (await client.list()).items;
    expect(soak).toMatchObject({ enabled: false, pausable: true, nextAt: null, trigger: { kind: "cron", expr: "0 2 * * *", tz: "Europe/Berlin" } });
    const resumed = await client.setEnabled(cronJob.id, { enabled: true, baseRevision: soak!.revision });
    expect(patched).toEqual({ paused: false });
    expect(resumed).toMatchObject({ id: cronJob.id, enabled: true });
  });

  it("says plainly when a one-time job can't resume because its time passed", async () => {
    const { request } = gateway({ [`PATCH /api/cron/${cronJob.id}`]: () => json({ error: "This one-time schedule has already passed" }, 409) });
    const client = createLiveScheduleClient({ gateway: createStudioScheduleGateway(request), computer });
    await expect(client.setEnabled(cronJob.id, { enabled: true, baseRevision: 1 })).rejects.toThrow("This one-time schedule has already passed.");
  });

  it("creates a gateway cron job in the chosen zone, and refuses triggers cron can't run", async () => {
    let posted: unknown;
    const { request } = gateway({ "POST /api/cron": (init) => { posted = JSON.parse(String(init?.body)); return json({ ...cronJob, id: "9b4e28ba-2fa1-11d2-883f-0016d3cca427", name: "Weekday repo audit", schedule: { type: "cron", cron: "0 9 * * 1-5", timezone: "Europe/Berlin" } }, 201); } });
    const client = createLiveScheduleClient({ gateway: createStudioScheduleGateway(request), computer });
    const created = await client.create({ name: "Weekday repo audit", prompt: "Check deps.", trigger: { kind: "cron", expr: "0 9 * * 1-5", tz: "Europe/Berlin" }, project: null, computerId: "local", agent: "matrix", notify: true });
    expect(posted).toEqual({ name: "Weekday repo audit", message: "Check deps.", schedule: { type: "cron", cron: "0 9 * * 1-5", timezone: "Europe/Berlin" } });
    expect(created).toMatchObject({ name: "Weekday repo audit", trigger: { kind: "cron", expr: "0 9 * * 1-5", tz: "Europe/Berlin" } });
    await expect(client.create({ name: "x", prompt: "y", trigger: { kind: "event", source: "email", description: "When mail arrives" }, project: null, computerId: "local", agent: "matrix", notify: true })).rejects.toThrow();
    expect(typeof client.runNow).toBe("function");
    expect(client.runOnce).toBeUndefined();
  });
});
