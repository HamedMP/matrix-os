import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, truncate, appendFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Real fs, with `rename` wrapped so one test can make a window write fail after its temp file exists.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});
import type { IncidentSummary } from "@matrix-os/contracts/onboarding-guardian";
import {
  JOURNAL_ARGS,
  MAX_LINE_BYTES,
  createLineSplitter,
  parseJournalLine,
  startJournalFollower,
} from "../../packages/gateway/src/guardian/watcher/journal.js";
import { createJsonlTailer } from "../../packages/gateway/src/guardian/watcher/file-tail.js";
import { createGuardianReporter } from "../../packages/gateway/src/guardian/watcher/reporter.js";
import {
  WINDOW_CAP_MS,
  cleanStaleWindowTemps,
  createWindowController,
  readWindowFile,
  writeWindowFile,
} from "../../packages/gateway/src/guardian/watcher/window.js";

const T0 = Date.parse("2026-12-04T10:00:00.000Z");
const DAY = 86_400_000;

const summary: IncidentSummary = {
  handle: "alice", clerkUserId: "user_abc", ruleId: "app_build_failed", errorClass: "app_build_failed",
  phase: "first_run", service: "matrix-gateway", action: "unknown", count: 1,
  fingerprint: "0123456789abcdef", at: new Date(T0).toISOString(),
};

describe("journal reading", () => {
  it("follows exactly the four watched units from now on, as JSON", () => {
    expect(JOURNAL_ARGS).toEqual([
      "-f", "-o", "json", "--since", "now",
      "-u", "matrix-gateway.service", "-u", "matrix-shell.service",
      "-u", "matrix-sync-agent.service", "-u", "matrix-code.service",
    ]);
  });

  it("splits chunks into lines and truncates lines over 16 KB without buffering the rest", () => {
    const lines: string[] = [];
    const splitter = createLineSplitter((line) => lines.push(line));
    splitter.push("a\nb");
    splitter.push("c\n");
    splitter.push("x".repeat(MAX_LINE_BYTES * 3));
    expect(splitter.pendingBytes()).toBeLessThanOrEqual(MAX_LINE_BYTES);
    splitter.push("tail\nz\n");
    expect(lines.slice(0, 2)).toEqual(["a", "bc"]);
    expect(lines[2]).toHaveLength(MAX_LINE_BYTES);
    expect(lines[3]).toBe("z");
  });

  it("parses journald JSON into unit, message and time, and rejects bad input", () => {
    const raw = JSON.stringify({ __REALTIME_TIMESTAMP: String(T0 * 1000), _SYSTEMD_UNIT: "init.scope", UNIT: "matrix-gateway.service", MESSAGE: "matrix-gateway.service: Main process exited" });
    expect(parseJournalLine(raw)).toEqual({ unit: "matrix-gateway", message: "matrix-gateway.service: Main process exited", at: T0 });
    const own = JSON.stringify({ __REALTIME_TIMESTAMP: String(T0 * 1000), _SYSTEMD_UNIT: "matrix-shell.service", MESSAGE: "hi" });
    expect(parseJournalLine(own)).toMatchObject({ unit: "matrix-shell" });
    expect(parseJournalLine("{not json")).toBeNull();
    expect(parseJournalLine(JSON.stringify({ _SYSTEMD_UNIT: "matrix-shell.service", MESSAGE: [104, 105] }))).toBeNull();
    expect(parseJournalLine(JSON.stringify({ _SYSTEMD_UNIT: "sshd.service", MESSAGE: "x" }))).toBeNull();
  });

  it("restarts journalctl with backoff when it exits, and stops cleanly", () => {
    vi.useFakeTimers();
    try {
      const children: Array<EventEmitter & { stdout: PassThrough; kill: ReturnType<typeof vi.fn> }> = [];
      const spawn = vi.fn(() => {
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: vi.fn() });
        children.push(child);
        return child;
      });
      const lines: unknown[] = [];
      const follower = startJournalFollower({ spawn, onLine: (line) => lines.push(line), log: () => {} });
      expect(spawn).toHaveBeenCalledWith("journalctl", JOURNAL_ARGS, expect.objectContaining({ stdio: ["ignore", "pipe", "ignore"] }));
      children[0]!.stdout.write(`${JSON.stringify({ _SYSTEMD_UNIT: "matrix-code.service", MESSAGE: "m", __REALTIME_TIMESTAMP: String(T0 * 1000) })}\n`);
      expect(lines).toEqual([{ unit: "matrix-code", message: "m", at: T0 }]);
      children[0]!.emit("exit", 1);
      vi.advanceTimersByTime(999);
      expect(spawn).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(spawn).toHaveBeenCalledTimes(2);
      children[1]!.emit("exit", 1);
      vi.advanceTimersByTime(1_999);
      expect(spawn).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(1);
      expect(spawn).toHaveBeenCalledTimes(3);
      follower.stop();
      expect(children[2]!.kill).toHaveBeenCalled();
      children[2]!.emit("exit", null);
      vi.advanceTimersByTime(120_000);
      expect(spawn).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("jsonl tailing", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "guardian-tail-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("starts at the end of existing files, reads appended lines, and handles truncation and rotation", async () => {
    const file = join(dir, "client-errors.jsonl");
    await writeFile(file, '{"old":1}\n');
    const lines: string[] = [];
    const tailer = createJsonlTailer({ dir, onLine: (line) => lines.push(line.message), now: () => T0, log: () => {} });
    await tailer.poll();
    expect(lines).toEqual([]);
    await appendFile(file, '{"new":1}\n{"partial"');
    await tailer.poll();
    expect(lines).toEqual(['{"new":1}']);
    await appendFile(file, ':2}\n');
    await tailer.poll();
    expect(lines).toEqual(['{"new":1}', '{"partial":2}']);
    await truncate(file, 0);
    await appendFile(file, '{"after-truncate":1}\n');
    await tailer.poll();
    expect(lines.at(-1)).toBe('{"after-truncate":1}');
    await rename(file, join(dir, "client-errors.jsonl.1"));
    await writeFile(file, '{"rotated":1}\n');
    await tailer.poll();
    expect(lines.at(-1)).toBe('{"rotated":1}');
    await writeFile(join(dir, "2026-12-05.jsonl"), '{"newfile":1}\n');
    await writeFile(join(dir, "notes.txt"), "ignored\n");
    await tailer.poll();
    expect(lines.at(-1)).toBe('{"newfile":1}');
    expect(lines).not.toContain("ignored");
  });

  it("skips to the end when the unread backlog exceeds 1 MiB, warning once without content", async () => {
    const file = join(dir, "2026-12-04.jsonl");
    await writeFile(file, "");
    const lines: string[] = [];
    const log = vi.fn();
    const tailer = createJsonlTailer({ dir, onLine: (line) => lines.push(line.message), now: () => T0, log });
    await tailer.poll();
    const secretLine = `${JSON.stringify({ secret: "x".repeat(200) })}\n`;
    await appendFile(file, secretLine.repeat(Math.ceil((1024 * 1024 + 1) / secretLine.length)));
    await tailer.poll();
    expect(lines).toEqual([]);
    await appendFile(file, secretLine.repeat(Math.ceil((1024 * 1024 + 1) / secretLine.length)));
    await tailer.poll();
    expect(lines).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]![0])).not.toContain("secret");
    await appendFile(file, '{"after":1}\n');
    await tailer.poll();
    expect(lines).toEqual(['{"after":1}']);
  });

  it("tolerates a missing log directory", async () => {
    const tailer = createJsonlTailer({ dir: join(dir, "missing"), onLine: () => {}, now: () => T0, log: () => {} });
    await expect(tailer.poll()).resolves.toBeUndefined();
  });
});

describe("platform reporter", () => {
  function okFetch(body: unknown, status = 200) {
    return vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  }

  it("posts summaries with per-handle auth, a 10 s timeout and no redirects", async () => {
    const fetchImpl = okFetch({ status: "inserted", windowEndsAt: "2026-12-18T00:00:00.000Z" });
    const onWindow = vi.fn();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const reporter = createGuardianReporter({ baseUrl: "https://platform.example/", handle: "alice", token: "t".repeat(64), fetchImpl, onWindow, log: () => {} });
    reporter.enqueue(summary);
    await reporter.flush();
    expect(fetchImpl).toHaveBeenCalledWith("https://platform.example/internal/guardian/incidents", expect.objectContaining({
      method: "POST", redirect: "error", body: JSON.stringify(summary),
      headers: expect.objectContaining({ "x-matrix-handle": "alice", authorization: `Bearer ${"t".repeat(64)}`, "content-type": "application/json" }),
    }));
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(onWindow).toHaveBeenCalledWith("2026-12-18T00:00:00.000Z");
    expect(reporter.queued()).toBe(0);
    timeout.mockRestore();
  });

  it("keeps summaries queued (max 200) while the platform is down, and retries in order", async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError("fetch failed"); });
    const reporter = createGuardianReporter({ baseUrl: "https://platform.example", handle: "alice", token: "t", fetchImpl, onWindow: vi.fn(), log: () => {} });
    for (let i = 0; i < 205; i += 1) reporter.enqueue({ ...summary, count: i + 1 });
    await reporter.flush();
    expect(reporter.queued()).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    fetchImpl.mockImplementation(async () => new Response(JSON.stringify({ status: "inserted", windowEndsAt: "2026-12-18T00:00:00.000Z" })));
    await reporter.flush();
    expect(reporter.queued()).toBe(0);
    expect(JSON.parse(String((fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].body)).count).toBe(6);
  });

  it("drops a summary the platform rejects, but retries on 5xx and 429", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 503 }));
    const reporter = createGuardianReporter({ baseUrl: "https://platform.example", handle: "alice", token: "t", fetchImpl, onWindow: vi.fn(), log: () => {} });
    reporter.enqueue(summary);
    await reporter.flush();
    expect(reporter.queued()).toBe(1);
    fetchImpl.mockImplementation(async () => new Response("{}", { status: 422 }));
    await reporter.flush();
    expect(reporter.queued()).toBe(0);
  });

  it("reports an inactive window as null so the watcher ends", async () => {
    const onWindow = vi.fn();
    const reporter = createGuardianReporter({ baseUrl: "https://platform.example", handle: "alice", token: "t", fetchImpl: okFetch({ status: "inactive", windowEndsAt: null }), onWindow, log: () => {} });
    reporter.enqueue(summary);
    await reporter.flush();
    expect(onWindow).toHaveBeenCalledWith(null);
  });

  it("fetches the window with per-handle auth", async () => {
    const fetchImpl = okFetch({ windowEndsAt: "2026-12-18T00:00:00.000Z" });
    const reporter = createGuardianReporter({ baseUrl: "https://platform.example", handle: "alice", token: "t", fetchImpl, onWindow: vi.fn(), log: () => {} });
    await expect(reporter.fetchWindow()).resolves.toEqual({ ok: true, windowEndsAt: "2026-12-18T00:00:00.000Z" });
    expect(fetchImpl).toHaveBeenCalledWith("https://platform.example/internal/guardian/window", expect.objectContaining({ method: "GET", redirect: "error" }));
    const failing = createGuardianReporter({ baseUrl: "https://platform.example", handle: "alice", token: "t", fetchImpl: okFetch({ windowEndsAt: "nope" }), onWindow: vi.fn(), log: () => {} });
    await expect(failing.fetchWindow()).resolves.toEqual({ ok: false });
  });

  it("keeps a summary queued, without rejecting, when the body read fails after the headers arrive", async () => {
    const broken = () => new Response(new ReadableStream({ start(controller) { controller.error(new TypeError("terminated")); } }), { status: 200 });
    const fetchImpl = vi.fn(async () => broken());
    const onWindow = vi.fn();
    const reporter = createGuardianReporter({ baseUrl: "https://platform.example", handle: "alice", token: "t", fetchImpl, onWindow, log: () => {} });
    reporter.enqueue(summary);
    await expect(reporter.flush()).resolves.toBeUndefined();
    expect(reporter.queued()).toBe(1);
    expect(onWindow).not.toHaveBeenCalled();
    await expect(reporter.fetchWindow()).resolves.toEqual({ ok: false });
  });

  it("stops reading and cancels a response body larger than 4 KiB", async () => {
    const pulls = { count: 0, cancelled: false };
    const huge = () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls.count += 1;
        if (pulls.count > 1_000) controller.close();
        else controller.enqueue(new Uint8Array(1_024).fill(0x20));
      },
      cancel() { pulls.cancelled = true; },
    }), { status: 200 });
    const reporter = createGuardianReporter({ baseUrl: "https://platform.example", handle: "alice", token: "t", fetchImpl: vi.fn(async () => huge()), onWindow: vi.fn(), log: () => {} });
    await expect(reporter.fetchWindow()).resolves.toEqual({ ok: false });
    expect(pulls.cancelled).toBe(true);
    expect(pulls.count).toBeLessThan(20);
  });
});

describe("guardian window", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "guardian-window-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("writes window.json atomically with mode 0640 and reads it back", async () => {
    const file = join(dir, "window.json");
    await writeWindowFile(file, "2026-12-18T00:00:00.000Z");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ endsAt: "2026-12-18T00:00:00.000Z" });
    expect((await stat(file)).mode & 0o777).toBe(0o640);
    await expect(readWindowFile(file)).resolves.toBe(Date.parse("2026-12-18T00:00:00.000Z"));
    await expect(readWindowFile(join(dir, "missing.json"))).resolves.toBeNull();
    await writeFile(file, "garbage");
    await expect(readWindowFile(file)).resolves.toBeNull();
  });

  it("refuses to write window.json through a symlinked file or directory", async () => {
    const target = join(dir, "target.json");
    await writeFile(target, "owner data");
    const file = join(dir, "window.json");
    await symlink(target, file);
    await expect(writeWindowFile(file, "2026-12-18T00:00:00.000Z")).rejects.toThrow();
    expect(await readFile(target, "utf8")).toBe("owner data");
    await expect(readWindowFile(file)).resolves.toBeNull();

    const realDir = join(dir, "elsewhere");
    await mkdir(realDir);
    const linkedDir = join(dir, "guardian");
    await symlink(realDir, linkedDir);
    await expect(writeWindowFile(join(linkedDir, "window.json"), "2026-12-18T00:00:00.000Z")).rejects.toThrow();
    expect(await readdir(realDir)).toEqual([]);
  });

  it("deletes its temp file when a window write fails, so no leftover waits for the next start", async () => {
    vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error("disk full"), { code: "ENOSPC" }));
    await expect(writeWindowFile(join(dir, "window.json"), "2026-12-18T00:00:00.000Z")).rejects.toThrow("disk full");
    expect(await readdir(dir)).toEqual([]);
  });

  it("rejects an oversized window.json without reading it as a window", async () => {
    const file = join(dir, "window.json");
    await writeFile(file, JSON.stringify({ endsAt: "2026-12-18T00:00:00.000Z", pad: "x".repeat(8_192) }));
    await expect(readWindowFile(file)).resolves.toBeNull();
  });

  it("keeps the latest of concurrent window writes and leaves no temp files", async () => {
    const file = join(dir, "window.json");
    const writes = ["2026-12-18T00:00:00.000Z", "2026-12-19T00:00:00.000Z", "2026-12-20T00:00:00.000Z"]
      .map((endsAt) => writeWindowFile(file, endsAt));
    await expect(Promise.all(writes)).resolves.toBeDefined();
    await expect(readWindowFile(file)).resolves.toBe(Date.parse("2026-12-20T00:00:00.000Z"));
    expect(await readdir(dir)).toEqual(["window.json"]);
  });

  it("removes only its own stale temp files, without following symlinks", async () => {
    const outside = join(dir, "outside.txt");
    await writeFile(outside, "keep");
    const guardian = join(dir, "guardian");
    await mkdir(guardian);
    await writeFile(join(guardian, "window.json.123.tmp"), "stale");
    await symlink(outside, join(guardian, "window.json.456.tmp"));
    await writeFile(join(guardian, "window.json"), '{"endsAt":"2026-12-18T00:00:00.000Z"}');
    await writeFile(join(guardian, "notes.tmp"), "other");
    await cleanStaleWindowTemps(guardian);
    expect((await readdir(guardian)).sort()).toEqual(["notes.tmp", "window.json"]);
    expect(await readFile(outside, "utf8")).toBe("keep");
  });

  function controller(now: number) {
    const persisted: string[] = [];
    const exit = vi.fn();
    const ctl = createWindowController({ now: () => now, firstStartedAt: T0, persist: async (endsAt) => { persisted.push(endsAt); }, exit, log: () => {} });
    return { ctl, persisted, exit };
  }

  it("keeps running inside the window and exits once it is past", async () => {
    const { ctl, persisted, exit } = controller(T0);
    await ctl.update("2026-12-18T00:00:00.000Z");
    expect(persisted).toEqual(["2026-12-18T00:00:00.000Z"]);
    expect(exit).not.toHaveBeenCalled();
    await ctl.update(new Date(T0 - 1).toISOString());
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("treats no window as ending now", async () => {
    const { ctl, persisted, exit } = controller(T0);
    await ctl.update(null);
    expect(persisted).toEqual([new Date(T0).toISOString()]);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("caps an unconfirmed window at 15 days from the first start", async () => {
    expect(WINDOW_CAP_MS).toBe(15 * DAY);
    const { ctl, persisted, exit } = controller(T0);
    await ctl.provisional(null);
    expect(persisted).toEqual([new Date(T0 + 15 * DAY).toISOString()]);
    expect(ctl.check(T0 + 15 * DAY - 1)).toBe(false);
    expect(ctl.check(T0 + 15 * DAY)).toBe(true);
    expect(exit).toHaveBeenCalledWith(0);
    const kept = controller(T0);
    await kept.ctl.provisional(T0 + 3 * DAY);
    expect(kept.persisted).toEqual([]);
    expect(kept.ctl.check(T0 + 3 * DAY)).toBe(true);
  });
});

describe("runWatcher startup", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "guardian-home-"));
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(home, "system", "guardian"), { recursive: true });
  });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  const env = () => ({
    PLATFORM_INTERNAL_URL: "https://platform.example", MATRIX_HANDLE: "alice", UPGRADE_TOKEN: "t".repeat(64),
    MATRIX_CLERK_USER_ID: "user_abc", MATRIX_HOME: home,
  });
  const fakeSpawn = () => vi.fn(() => Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: vi.fn() }));
  const windowFile = () => join(home, "system", "guardian", "window.json");

  it("exits 0 without spawning anything when it is not configured", async () => {
    const exit = vi.fn();
    const spawn = fakeSpawn();
    const { runWatcher } = await import("../../packages/gateway/src/guardian/watcher/watcher.js");
    await runWatcher({ env: { MATRIX_HOME: home }, spawn, fetchImpl: vi.fn(), now: () => T0, log: () => {}, exit });
    expect(exit).toHaveBeenCalledWith(0);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("exits 0 when window.json says the window is over", async () => {
    await writeWindowFile(windowFile(), new Date(T0 - 1).toISOString());
    const exit = vi.fn();
    const fetchImpl = vi.fn();
    const { runWatcher } = await import("../../packages/gateway/src/guardian/watcher/watcher.js");
    await runWatcher({ env: env(), spawn: fakeSpawn(), fetchImpl, now: () => T0, log: () => {}, exit });
    expect(exit).toHaveBeenCalledWith(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("writes window.json and exits 0 when the platform has no window for the owner", async () => {
    const exit = vi.fn();
    const spawn = fakeSpawn();
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ windowEndsAt: null })));
    const { runWatcher } = await import("../../packages/gateway/src/guardian/watcher/watcher.js");
    await runWatcher({ env: env(), spawn, fetchImpl, now: () => T0, log: () => {}, exit });
    expect(exit).toHaveBeenCalledWith(0);
    expect(spawn).not.toHaveBeenCalled();
    await expect(readWindowFile(windowFile())).resolves.toBe(T0);
  });

  it("keeps watching with a 15-day provisional window when the platform is unreachable", async () => {
    const exit = vi.fn();
    const spawn = fakeSpawn();
    const fetchImpl = vi.fn(async () => { throw new TypeError("fetch failed"); });
    const { runWatcher } = await import("../../packages/gateway/src/guardian/watcher/watcher.js");
    const handle = await runWatcher({ env: env(), spawn, fetchImpl, now: () => T0, log: () => {}, exit });
    try {
      expect(exit).not.toHaveBeenCalled();
      expect(spawn).toHaveBeenCalledTimes(1);
      await expect(readWindowFile(windowFile())).resolves.toBe(T0 + 15 * DAY);
    } finally {
      handle?.stop();
    }
  });

  it("reports a detected incident and follows the window from the response", async () => {
    const exit = vi.fn();
    const children: Array<EventEmitter & { stdout: PassThrough; kill: ReturnType<typeof vi.fn> }> = [];
    const spawn = vi.fn(() => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: vi.fn() });
      children.push(child);
      return child;
    });
    const fetchImpl = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/window")
      ? { windowEndsAt: "2026-12-18T00:00:00.000Z" }
      : { status: "inserted", windowEndsAt: "2026-12-19T00:00:00.000Z" })));
    const { runWatcher } = await import("../../packages/gateway/src/guardian/watcher/watcher.js");
    const handle = await runWatcher({ env: env(), spawn, fetchImpl: fetchImpl as unknown as typeof fetch, now: () => T0, log: () => {}, exit });
    try {
      await expect(readWindowFile(windowFile())).resolves.toBe(Date.parse("2026-12-18T00:00:00.000Z"));
      children[0]!.stdout.write(`${JSON.stringify({ _SYSTEMD_UNIT: "matrix-gateway.service", MESSAGE: "[app-runtime] build_failed /home/matrix/secret", __REALTIME_TIMESTAMP: String(T0 * 1000) })}\n`);
      await vi.waitFor(async () => expect(await readWindowFile(windowFile())).toBe(Date.parse("2026-12-19T00:00:00.000Z")));
      const post = fetchImpl.mock.calls.find(([url]) => url.endsWith("/incidents")) as unknown as [string, RequestInit];
      expect(JSON.parse(String(post[1].body))).toMatchObject({ ruleId: "app_build_failed", handle: "alice", clerkUserId: "user_abc" });
      expect(String(post[1].body)).not.toContain("secret");
    } finally {
      handle?.stop();
    }
  });
});
