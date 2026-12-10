import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely } from "kysely";
import type { KernelEvent } from "@matrix-os/kernel";
import { createCronJobRunner, type CronJobRunner } from "../../../packages/gateway/src/cron/agent-runner.js";
import {
  bootstrapCronRunDatabase, createCronRunRepository, type CronRunDatabase, type CronRunRepository,
} from "../../../packages/gateway/src/cron/run-repository.js";
import type { CronJob } from "../../../packages/gateway/src/cron/types.js";
import type { Dispatcher } from "../../../packages/gateway/src/dispatcher.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

// Outcome: a schedule made in Studio runs its prompt through the Matrix agent and its run shows
// what happened. Faults detected: agent jobs doing nothing, reminder jobs starting agent runs,
// failures recorded as successes or with raw error text, overlapping runs of one job, hung runs
// never settling, failure notices sent when the owner turned them off, and each run starting
// an unrelated conversation.

const OWNER = "owner_a";

function job(overrides: Partial<CronJob> = {}): CronJob {
  return {
    id: "job-1", name: "Morning brief", message: "Summarize my inbox",
    schedule: { type: "cron", cron: "0 9 * * *" }, createdAt: "2026-12-01T00:00:00.000Z",
    runAs: { kind: "agent", label: "Matrix", project: null }, ...overrides,
  };
}

type DispatchCall = Parameters<Dispatcher["dispatch"]>;
type Script = (...args: DispatchCall) => Promise<void>;

function reply(sessionId: string, text: string): Script {
  return async (_message, _session, onEvent) => {
    await onEvent({ type: "init", sessionId } as KernelEvent);
    await onEvent({ type: "text", text } as KernelEvent);
    await onEvent({ type: "result", data: { sessionId, cost: 0, turns: 1 } } as unknown as KernelEvent);
  };
}

let db: Kysely<CronRunDatabase>;
let runs: CronRunRepository;
let calls: DispatchCall[];
let script: Script;
let send: ReturnType<typeof vi.fn>;
let runner: CronJobRunner;
let conversations: { begin: ReturnType<typeof vi.fn>; addUserMessage: ReturnType<typeof vi.fn>; appendAssistantText: ReturnType<typeof vi.fn> };
let finalize: ReturnType<typeof vi.fn>;
let logBestEffortFailure: ReturnType<typeof vi.fn>;

function makeRunner(options: { runs?: CronRunRepository | null; timeoutMs?: number; maxConcurrent?: number } = {}): CronJobRunner {
  return createCronJobRunner({
    ownerId: OWNER,
    runs: options.runs === undefined ? runs : options.runs,
    dispatcher: { dispatch: (...args: DispatchCall) => { calls.push(args); return script(...args); } },
    channelManager: { send },
    conversations, finalize, logBestEffortFailure,
    timeoutMs: options.timeoutMs ?? 60_000,
    maxConcurrent: options.maxConcurrent ?? 4,
  });
}

beforeEach(async () => {
  const pglite = await createTestPGlite();
  db = new Kysely<CronRunDatabase>({ dialect: pglite.dialect });
  await bootstrapCronRunDatabase(db);
  runs = createCronRunRepository(db);
  calls = [];
  script = reply("sess-1", "Inbox: 3 new mails\nDetails follow");
  send = vi.fn(async () => undefined);
  conversations = { begin: vi.fn(), addUserMessage: vi.fn(), appendAssistantText: vi.fn() };
  finalize = vi.fn();
  logBestEffortFailure = vi.fn();
  runner = makeRunner();
}, 30_000);

afterEach(async () => {
  runner.stop();
  await db.destroy();
});

describe("cron job runs", () => {
  it("sends a reminder with a channel target to its channel and starts no agent run", async () => {
    await runner.trigger(job({ target: { channel: "telegram", chatId: "42" } }));
    expect(calls).toHaveLength(0);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ channelId: "telegram", chatId: "42" }));
    expect(await runs.list({ ownerId: OWNER, limit: 10 })).toEqual([]);
  });

  it("runs a job without a channel target through the Matrix agent as background work and records it", async () => {
    await runner.trigger(job());
    expect(calls).toHaveLength(1);
    const [message, sessionId, , context, abort, overrides] = calls[0]!;
    expect(message).toBe("Summarize my inbox");
    expect(sessionId).toBeUndefined();
    expect(context).toEqual({ senderId: "cron", senderName: "Morning brief" });
    expect(context).not.toHaveProperty("channel");
    expect(abort).toBeInstanceOf(AbortController);
    expect(overrides).toEqual({ fundedRequestClass: "background" });

    const [run] = await runs.list({ ownerId: OWNER, jobId: "job-1", limit: 10 });
    expect(run).toMatchObject({ status: "succeeded", trigger: "schedule", summary: "Inbox: 3 new mails", sessionId: "sess-1" });
    expect(run!.durationMs).toEqual(expect.any(Number));
    expect(conversations.begin).toHaveBeenCalledWith("sess-1");
    expect(conversations.addUserMessage).toHaveBeenCalledWith("sess-1", "Summarize my inbox");
    expect(conversations.appendAssistantText).toHaveBeenCalledWith("sess-1", "Inbox: 3 new mails\nDetails follow");
    expect(finalize).toHaveBeenCalledWith("sess-1");
    expect(send).not.toHaveBeenCalled();
  });

  it("leaves a job saved before agent runs (no channel, no runAs) doing nothing, as before", async () => {
    await runner.trigger(job({ runAs: undefined }));
    expect(calls).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
    expect(await runner.runNow(job({ runAs: undefined }))).toEqual({ status: "not_runnable" });
  });

  it("continues the job's conversation on the next run", async () => {
    await runner.trigger(job());
    await runner.trigger(job());
    expect(calls[1]![1]).toBe("sess-1");
  });

  it("records a failed dispatch generically and notifies the owner's phones", async () => {
    script = async () => { throw new Error("Anthropic 529 overloaded: secret-ish detail"); };
    await runner.trigger(job());
    const [run] = await runs.list({ ownerId: OWNER, limit: 10 });
    expect(run).toMatchObject({ status: "failed", summary: "Failed", failureCode: "failed" });
    // Text fields only: random ids and timestamps can contain "529" by chance.
    const text = Object.entries(run!).filter(([key, value]) => typeof value === "string" && !/(Id|At)$/.test(key)).map(([, value]) => value);
    expect(text.join(" ")).not.toMatch(/Anthropic|529|secret/);
    expect(send).toHaveBeenCalledTimes(1);
    const notice = send.mock.calls[0]![0] as { channelId: string; chatId: string; text: string };
    expect(notice.channelId).toBe("push");
    expect(notice.text).toContain("Morning brief");
    expect(notice.text).not.toMatch(/Anthropic|529/);
  });

  it("sends no failure notice when the job's notify is off", async () => {
    script = async () => { throw new Error("boom"); };
    await runner.trigger(job({ notify: false }));
    expect((await runs.list({ ownerId: OWNER, limit: 10 }))[0]).toMatchObject({ status: "failed" });
    expect(send).not.toHaveBeenCalled();
  });

  it("records a refusal as failed", async () => {
    script = async (_m, _s, onEvent) => {
      await onEvent({ type: "init", sessionId: "sess-2" } as KernelEvent);
      await onEvent({ type: "refusal", reason: "model_refusal_no_fallback", stopReason: "refusal" } as KernelEvent);
    };
    await runner.trigger(job());
    expect((await runs.list({ ownerId: OWNER, limit: 10 }))[0]).toMatchObject({ status: "failed", failureCode: "refused", sessionId: "sess-2" });
  });

  it("aborts a run that takes too long and records it as timed out", async () => {
    runner.stop();
    runner = makeRunner({ timeoutMs: 50 });
    script = (_m, _s, _e, _c, abort) => new Promise<void>((resolve) => {
      abort!.signal.addEventListener("abort", () => resolve());
    });
    await runner.trigger(job());
    expect((await runs.list({ ownerId: OWNER, limit: 10 }))[0]).toMatchObject({ status: "failed", failureCode: "timeout", summary: "Failed: timed out" });
  });

  it("skips a scheduled occurrence while the job's previous run is still going", async () => {
    let release!: () => void;
    script = () => new Promise<void>((resolve) => { release = resolve; });
    const first = runner.trigger(job());
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await runner.trigger(job());
    expect(calls).toHaveLength(1);
    release();
    await first;
    const listed = await runs.list({ ownerId: OWNER, limit: 10 });
    expect(listed.map((run) => run.status).sort()).toEqual(["skipped", "succeeded"]);
    expect(listed.find((run) => run.status === "skipped")).toMatchObject({ failureCode: "overlap" });
  });

  it("runs a job now and refuses a second run-now while it is going", async () => {
    let release!: () => void;
    script = () => new Promise<void>((resolve) => { release = resolve; });
    const started = await runner.runNow(job());
    expect(started).toMatchObject({ status: "started", run: { status: "running", trigger: "manual", jobId: "job-1" } });
    expect(await runner.runNow(job())).toEqual({ status: "busy" });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    release();
    if (started.status !== "started") throw new Error("not started");
    await started.done;
    expect((await runs.list({ ownerId: OWNER, limit: 10 }))[0]).toMatchObject({ status: "succeeded", trigger: "manual" });
  });

  it("refuses a run-now for a job with a channel target", async () => {
    expect(await runner.runNow(job({ target: { channel: "push", chatId: "owner" } }))).toEqual({ status: "not_runnable" });
  });

  it("skips occurrences beyond the concurrent run limit", async () => {
    runner.stop();
    runner = makeRunner({ maxConcurrent: 1 });
    let release!: () => void;
    script = () => new Promise<void>((resolve) => { release = resolve; });
    const first = runner.trigger(job());
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await runner.trigger(job({ id: "job-2" }));
    expect(calls).toHaveLength(1);
    release();
    await first;
    expect((await runs.list({ ownerId: OWNER, jobId: "job-2", limit: 10 }))[0]).toMatchObject({ status: "skipped", failureCode: "capacity" });
  });

  it("still runs scheduled jobs without a history store and reports run-now unavailable", async () => {
    runner.stop();
    runner = makeRunner({ runs: null });
    await runner.trigger(job());
    expect(calls).toHaveLength(1);
    expect(await runner.runNow(job())).toEqual({ status: "unavailable" });
  });

  it("marks a run interrupted when the gateway stops it", async () => {
    script = (_m, _s, _e, _c, abort) => new Promise<void>((resolve) => {
      abort!.signal.addEventListener("abort", () => resolve());
    });
    const pending = runner.trigger(job());
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    runner.stop();
    await pending;
    expect((await runs.list({ ownerId: OWNER, limit: 10 }))[0]).toMatchObject({ status: "failed", failureCode: "interrupted" });
    expect(send).not.toHaveBeenCalled();
  });
});
