// Herdr sessions on a Matrix computer (spec 651 J6): the same herdr-core the
// Herdr app uses there, reached over a byte stream the host does not own.
// Outcome protected: a terminal either app starts is listed, opened and ended
// by the other, and the app never does more on that computer than that.
import { execFileSync, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connectHc, type HcSocket } from "@matrix-os/herdr-core-client/client";
import { encodeFrame, HC_FRAME } from "@matrix-os/herdr-core-client/protocol";
import { createAttachmentSlots, createHcSessions } from "@matrix-os/herdr-core-client/sessions";
import {
  acceptsRemoteCore, createHerdrSessionHost, HERDR_SESSION_METHODS, HerdrTransportError, restrictHcConnection,
} from "@matrix-os/herdr-core-client/session-host";
import { fakeCore } from "./fixtures/fake-herdr-core";

const REMOTE_HELLO = { version: "0.1.14", generation: 1, framed: true, features: ["framed", "attach", "events", "status", "shell"],
  methods: ["hello", "terminal.run", "terminal.list", "terminal.kill", "terminal.attach", "server.stop", "machine.add", "file.write"], core: {} };
type Call = { id: number; method: string; params: Record<string, unknown> };
type Core = ReturnType<typeof fakeCore>;

describe("which remote cores are accepted", () => {
  const hello = (overrides: Partial<typeof REMOTE_HELLO>) => ({ ...REMOTE_HELLO, ...overrides });
  it("accepts 0.1.14 and later in the 0.1 line when every feature and method it uses is present", () => {
    for (const version of ["0.1.14", "0.1.19", "0.1.20", "0.1.999"]) expect(acceptsRemoteCore(hello({ version })), version).toBe(true);
  });
  it("refuses older, newer-line and unreadable versions", () => {
    for (const version of ["0.1.13", "0.1.9", "0.2.0", "1.0.0", "0.1.20-beta", "0.1", "", "0.1.14\n"]) {
      expect(acceptsRemoteCore(hello({ version })), JSON.stringify(version)).toBe(false);
    }
  });
  it("refuses a core missing a feature or method this feature needs", () => {
    expect(acceptsRemoteCore(hello({ features: ["framed", "attach"] }))).toBe(false);
    expect(acceptsRemoteCore(hello({ methods: ["hello", "terminal.list", "terminal.attach", "terminal.kill"] }))).toBe(false);
  });
});

describe("what may be sent to a remote core", () => {
  it("passes only the listed methods and refuses everything else before it is written", async () => {
    const core = fakeCore({ hello: { result: REMOTE_HELLO } });
    core.onCall((call) => core.reply(call.id, { result: { terminals: [] } }));
    const connection = restrictHcConnection(await connectHc({ open: () => core.socket, accepts: () => true }), new Set(HERDR_SESSION_METHODS));
    await connection.call("terminal.list", {});
    for (const method of ["server.stop", "server.restart", "machine.add", "machine.exec", "file.write", "doc.set", "terminal.send", "terminal.keys", "terminal.put", "terminal.rm", "rpc.discover"]) {
      await expect(connection.call(method, {}), method).rejects.toThrow("not allowed");
    }
    expect(core.sent.calls.map((call) => call.method)).toEqual(["terminal.list"]);
    expect([...HERDR_SESSION_METHODS].sort()).toEqual(["terminal.attach", "terminal.kill", "terminal.list", "terminal.run"]);
  });
});

describe("Desktop Link start timing in the Herdr client", () => {
  const clockToken = "1".repeat(32);

  it("takes a fresh desktop timing sample and charges transit to the caller's budget", async () => {
    const core = fakeCore({ hello: { result: { ...REMOTE_HELLO, matrix_start_deadline: true, matrix_start_clock: true } } });
    const elapsed = vi.spyOn(performance, "now").mockReturnValue(100);
    const wall = vi.spyOn(Date, "now").mockReturnValue(900_000);
    try {
      core.onCall((request) => {
        if (request.method === "matrix.start_clock") {
          elapsed.mockReturnValue(600);
          // A backward wall-clock adjustment on the Gateway cannot add time.
          wall.mockReturnValue(750_000);
          core.reply(request.id, { result: { token: clockToken } });
        } else core.reply(request.id, { result: { address: "t7" } });
      });
      const connection = await connectHc({ open: () => core.socket, accepts: () => true });
      await expect(connection.call("terminal.run", { argv: ["pwd"] }, 2_000)).resolves.toEqual({ address: "t7" });
      expect(core.sent.calls.map(({ method }) => method)).toEqual(["matrix.start_clock", "terminal.run"]);
      expect(core.sent.calls[1]?.params).toEqual({ argv: ["pwd"], start_clock_token: clockToken, start_budget_ms: expect.any(Number) });
      expect(core.sent.calls[1]?.params.start_budget_ms).toBeGreaterThan(1_475);
      expect(core.sent.calls[1]?.params.start_budget_ms).toBeLessThan(1_500);
      connection.close();
    } finally {
      elapsed.mockRestore();
      wall.mockRestore();
    }
  });

  it("does not send a start when the timing reply uses up the caller's budget", async () => {
    const core = fakeCore({ hello: { result: { ...REMOTE_HELLO, matrix_start_clock: true } } });
    const elapsed = vi.spyOn(performance, "now").mockReturnValue(100);
    try {
      core.onCall((request) => {
        elapsed.mockReturnValue(2_100);
        core.reply(request.id, { result: { token: clockToken } });
      });
      const connection = await connectHc({ open: () => core.socket, accepts: () => true });
      await expect(connection.call("terminal.run", { argv: ["pwd"] }, 2_000)).rejects.toThrow(/terminal start expired/);
      expect(core.sent.calls.map(({ method }) => method)).toEqual(["matrix.start_clock"]);
      connection.close();
    } finally {
      elapsed.mockRestore();
    }
  });

  it.each([
    { scenario: "caller suspension", resumedMonotonic: 100, resumedWall: 902_001 },
    { scenario: "a caller wall-clock rollback", resumedMonotonic: 2_101, resumedWall: 800_000 },
  ])("expires a queued start across $scenario", async ({ resumedMonotonic, resumedWall }) => {
    const core = fakeCore({ hello: { result: REMOTE_HELLO } });
    const connection = await connectHc({ open: () => core.socket, accepts: () => true });
    const sessions = createHcSessions({ ensure: async () => connection, now: () => Date.now() }, { output: vi.fn(), closed: vi.fn() });
    let releaseFirst: (id: number) => void = () => {};
    const firstReceived = new Promise<number>((resolve) => { releaseFirst = resolve; });
    core.onCall(({ id }) => {
      if (core.sent.calls.length === 1) releaseFirst(id);
      else core.reply(id, { result: { address: "t8" } });
    });

    const monotonic = vi.spyOn(performance, "now").mockReturnValue(100);
    const wall = vi.spyOn(Date, "now").mockReturnValue(900_000);
    try {
      const first = sessions.run({ line: "pwd" });
      const queued = sessions.run({ line: "date" }, { deadlineMs: 2_000 });
      const expires = expect(queued).rejects.toThrow(/terminal start expired/);
      const firstId = await firstReceived;
      monotonic.mockReturnValue(resumedMonotonic);
      wall.mockReturnValue(resumedWall);
      core.reply(firstId, { result: { address: "t7" } });
      await expect(first).resolves.toBe("t7");
      await expires;
      expect(core.sent.calls).toHaveLength(1);
    } finally {
      monotonic.mockRestore();
      wall.mockRestore();
      connection.close();
    }
  });

  it("keeps the legacy deadline when the paired client cannot sample its clock", async () => {
    const core = fakeCore({ hello: { result: { ...REMOTE_HELLO, matrix_start_deadline: true } } });
    const wall = vi.spyOn(Date, "now").mockReturnValue(900_000);
    try {
      core.onCall(({ id }) => core.reply(id, { result: { address: "t7" } }));
      const connection = await connectHc({ open: () => core.socket, accepts: () => true });
      await expect(connection.call("terminal.run", {}, 2_000)).resolves.toEqual({ address: "t7" });
      expect(core.sent.calls).toMatchObject([{ method: "terminal.run", params: { start_deadline_ms: 901_999 } }]);
      connection.close();
    } finally {
      wall.mockRestore();
    }
  });
});

describe("herdr session host against a scripted core", () => {
  beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(() => { vi.useRealTimers(); });

  function start(script: (core: Core, call: Call) => void, overrides: Partial<Parameters<typeof createHerdrSessionHost>[0]> = {}, hello: Record<string, unknown> = { result: REMOTE_HELLO }) {
    const cores: Core[] = [];
    const sink = { output: vi.fn(), closed: vi.fn() };
    const open = vi.fn(async (): Promise<HcSocket> => {
      const core = fakeCore({ hello });
      core.onCall((call) => script(core, call));
      cores.push(core);
      return core.socket;
    });
    const host = createHerdrSessionHost({ open, ...overrides }, sink);
    return { host, sink, open, cores };
  }
  const script = (terminals: unknown[] = []) => (core: Core, call: Call) => {
    if (call.method === "terminal.list") core.reply(call.id, { result: { terminals } });
    if (call.method === "terminal.run") core.reply(call.id, { result: { address: "t7" } });
    if (call.method === "terminal.kill") core.reply(call.id, { result: {} });
    if (call.method === "terminal.attach") core.reply(call.id, { result: { channel: 5 } });
  };
  /** A stream that ends the way the transport reports it. */
  function failing(error: Error) {
    const socket = new EventEmitter() as EventEmitter & HcSocket;
    socket.write = () => { queueMicrotask(() => { socket.emit("error", error); socket.emit("close"); }); };
    socket.destroy = () => undefined;
    return socket;
  }

  it("lists the computer's own terminals with safe titles and never another machine's", async () => {
    const { host } = start(script([
      { address: "t3", state: "live", title: "‮claude\u0007", status: { state: "working", message: "free text" } },
      { address: "laptop/t1", state: "live", title: "reached through that core" },
      { address: "t4", state: "finished" },
    ]));
    expect(await host.list()).toEqual([{ id: "t3", title: "claude", status: "working" }]);
    expect(host.status()).toBe("ready");
  });

  it("starts that computer's own shell and sends no program, directory or environment of its own", async () => {
    const { host, cores } = start(script());
    expect(await host.create({ cols: 100, rows: 30 })).toBe("t7");
    expect(cores[0]!.sent.calls).toEqual([expect.objectContaining({ method: "terminal.run", params: {
      size: { cols: 100, rows: 30 }, env: { TERM: "xterm-256color", COLORTERM: "truecolor" }, no_parent: true, no_notify: true, wait: false,
    } })]);
  });

  it("rate-limits creation instead of capping how many terminals exist", async () => {
    let time = 1_000;
    const { host } = start(script(), { now: () => time });
    for (let index = 0; index < 10; index += 1) expect(await host.create({ cols: 80, rows: 24 })).toBe("t7");
    expect(await host.create({ cols: 80, rows: 24 })).toBeNull();
    time += 10_001;
    expect(await host.create({ cols: 80, rows: 24 })).toBe("t7");
  });

  it("only ever sends the four terminal methods across a whole session", async () => {
    const { host, cores } = start(script());
    await host.list();
    await host.create({ cols: 80, rows: 24 });
    const attachId = await host.attach("t7", { cols: 80, rows: 24 });
    host.detach(attachId);
    await host.kill("t7");
    host.dispose();
    const sent = new Set(cores[0]!.sent.calls.map((call) => call.method));
    for (const method of sent) expect(HERDR_SESSION_METHODS).toContain(method);
    expect(sent.size).toBe(4);
  });

  it("carries output through the shared flow control and ends attachments when the line drops", async () => {
    let time = 0;
    const { host, sink, cores, open } = start(script(), { now: () => time, random: () => 1 });
    const attachId = await host.attach("t7", { cols: 80, rows: 24 });
    const core = cores[0]!;
    core.stream(5, HC_FRAME.DATA, Buffer.from("hello"));
    expect(sink.output).toHaveBeenCalledWith(attachId, "hello");
    // Nothing is credited until the window says it took the output.
    expect(core.sent.frames.filter((frame) => frame.kind === HC_FRAME.CREDIT)).toHaveLength(0);
    expect(host.acknowledge(attachId, 1)).toBe(true);
    expect(core.sent.frames.filter((frame) => frame.kind === HC_FRAME.CREDIT)).toHaveLength(1);
    expect(host.input(attachId, "ls\r", false)).toBe(true);
    expect(core.sent.frames.some((frame) => frame.channel === 5 && frame.kind === HC_FRAME.DATA && frame.payload.toString() === "ls\r")).toBe(true);

    core.socket.emit("close");
    expect(sink.closed).toHaveBeenCalledWith(attachId);
    expect(host.input(attachId, "x", false)).toBe(false);
    // A dropped line is a failure like any other: reported, and not redialed on the next poll.
    expect(host.status()).toBe("unavailable");
    await expect(host.list()).rejects.toThrow();
    expect(open).toHaveBeenCalledTimes(1);
    // The terminal is still running there: after the wait the next use reconnects, and nothing was ended.
    time += 1_001;
    expect(await host.list()).toEqual([]);
    expect(host.status()).toBe("ready");
    expect(open).toHaveBeenCalledTimes(2);
    expect(cores.flatMap((each) => each.sent.calls).some((call) => call.method === "terminal.kill")).toBe(false);
  });

  it("refuses an unsupported core, sends it nothing more, and does not redial until asked", async () => {
    const { host, open, cores } = start(script(), {}, { result: { ...REMOTE_HELLO, version: "0.1.9" } });
    await expect(host.list()).rejects.toThrow();
    expect(host.status()).toBe("unsupported");
    expect(cores[0]!.sent.calls).toEqual([]);
    await expect(host.list()).rejects.toThrow();
    expect(open).toHaveBeenCalledTimes(1);
    host.retry();
    await expect(host.list()).rejects.toThrow();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["not-installed", "not-installed"], ["identity-changed", "identity-changed"], ["not-enabled", "not-enabled"],
  ] as const)("reports a transport that ends as %s with that fixed status, without redialing", async (kind, status) => {
    const open = vi.fn(async () => failing(new HerdrTransportError(kind)));
    const { host } = start(script(), { open });
    await expect(host.list()).rejects.toThrow();
    expect(host.status()).toBe(status);
    await expect(host.create({ cols: 80, rows: 24 })).rejects.toThrow();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("treats text before the handshake as unavailable, never as a crash", async () => {
    const noisy = new EventEmitter() as EventEmitter & HcSocket;
    noisy.write = () => { queueMicrotask(() => noisy.emit("data", Buffer.from("motd: welcome\n"))); };
    noisy.destroy = () => undefined;
    const { host } = start(script(), { open: async () => noisy });
    await expect(host.list()).rejects.toThrow();
    expect(host.status()).toBe("unavailable");
  });

  it("does not keep a connection that broke in the same read as its handshake", async () => {
    let time = 0;
    const working = start(script());
    let broken = true;
    const open = vi.fn(async (): Promise<HcSocket> => {
      if (!broken) return working.open();
      const socket = new EventEmitter() as EventEmitter & HcSocket;
      const oversized = Buffer.alloc(9);
      oversized.writeUInt8(HC_FRAME.DATA, 4);
      oversized.writeUInt32LE(0xffffffff, 5);
      socket.write = () => { queueMicrotask(() => socket.emit("data", Buffer.concat([
        Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: REMOTE_HELLO })}\n`), oversized,
      ]))); };
      socket.destroy = () => undefined;
      return socket;
    });
    const { host } = start(script(), { open, now: () => time, random: () => 1 });
    await expect(host.list()).rejects.toThrow();
    expect(host.status()).toBe("unavailable");
    // The dead connection is not kept: after the wait the next use dials again.
    broken = false;
    time += 1_001;
    expect(await host.list()).toEqual([]);
    expect(host.status()).toBe("ready");
  });

  it("backs off after a failed connection instead of dialing on every poll", async () => {
    let time = 0;
    let fail = true;
    const working = start(script());
    const open = vi.fn(async () => { if (fail) throw new Error("connect failed"); return working.open(); });
    const { host } = start(script(), { open, now: () => time, random: () => 1 });
    await expect(host.list()).rejects.toThrow();
    expect(host.status()).toBe("unavailable");
    for (let poll = 0; poll < 5; poll += 1) await expect(host.list()).rejects.toThrow();
    expect(open).toHaveBeenCalledTimes(1);
    time += 1_001;
    await expect(host.list()).rejects.toThrow();
    expect(open).toHaveBeenCalledTimes(2);
    // The wait doubles, up to half a minute.
    time += 1_001;
    await expect(host.list()).rejects.toThrow();
    expect(open).toHaveBeenCalledTimes(2);
    time += 1_000;
    fail = false;
    expect(await host.list()).toEqual([]);
    expect(host.status()).toBe("ready");
  });

  it("waits longer each time a computer accepts the connection and then drops it", async () => {
    let time = 0;
    const { host, cores, open } = start(script(), { now: () => time, random: () => 1 });
    await host.list();
    cores[0]!.socket.emit("close");
    time += 1_001;
    await host.list();
    cores[1]!.socket.emit("close");
    // The second drop in a row doubles the wait: a handshake alone does not reset it.
    time += 1_001;
    await expect(host.list()).rejects.toThrow();
    expect(open).toHaveBeenCalledTimes(2);
    time += 1_000;
    await host.list();
    expect(open).toHaveBeenCalledTimes(3);
    // A connection that held for a while starts over at the shortest wait.
    time += 60_000;
    cores[2]!.socket.emit("close");
    time += 1_001;
    await host.list();
    expect(open).toHaveBeenCalledTimes(4);
  });

  it("closes an idle connection and keeps one that has a terminal open", async () => {
    vi.useFakeTimers();
    const idle = start(script(), { idleMs: 60_000 });
    await idle.host.list();
    await vi.advanceTimersByTimeAsync(60_001);
    expect(idle.cores[0]!.socket.destroyed).toBe(true);
    expect(idle.sink.closed).not.toHaveBeenCalled();
    // Closing an idle connection is not a failure: no status change and no wait.
    expect(idle.host.status()).toBe("ready");
    await idle.host.list();
    expect(idle.open).toHaveBeenCalledTimes(2);

    const busy = start(script(), { idleMs: 60_000 });
    await busy.host.attach("t7", { cols: 80, rows: 24 });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(busy.cores[0]!.socket.destroyed).toBe(false);
  });

  // Fault detected (review, ENG-574): a start waiting 75 s for a desktop owner's approval
  // had its connection closed by the 60 s idle timer, so an approved start failed.
  it("keeps a connection whose call the core has not answered yet", async () => {
    vi.useFakeTimers();
    let answer: () => void = () => {};
    const slow = start((core, call) => {
      if (call.method === "terminal.run") answer = () => core.reply(call.id, { result: { address: "t7" } });
    }, { idleMs: 60_000, callTimeoutMs: 75_000 });
    const started = slow.host.create({ cols: 80, rows: 24 });
    await vi.advanceTimersByTimeAsync(70_000);
    expect(slow.cores[0]!.socket.destroyed).toBe(false);
    answer();
    await expect(started).resolves.toBe("t7");
    await vi.advanceTimersByTimeAsync(60_001);
    expect(slow.cores[0]!.socket.destroyed).toBe(true);
  });

  it("shares one attachment budget and one id space between computers", async () => {
    const slots = createAttachmentSlots(3);
    const one = start(script(), { slots });
    const two = start(script(), { slots });
    const ids = [await one.host.attach("t7", { cols: 80, rows: 24 }), await two.host.attach("t7", { cols: 80, rows: 24 })];
    two.cores[0]!.onCall((call) => { if (call.method === "terminal.attach") two.cores[0]!.reply(call.id, { result: { channel: 6 } }); });
    ids.push(await two.host.attach("t7", { cols: 80, rows: 24 }));
    expect(new Set(ids).size).toBe(3);
    await expect(one.host.attach("t7", { cols: 80, rows: 24 })).rejects.toThrow("too many");
    two.host.detach(ids[1]!);
    one.cores[0]!.onCall((call) => { if (call.method === "terminal.attach") one.cores[0]!.reply(call.id, { result: { channel: 8 } }); });
    const next = await one.host.attach("t7", { cols: 80, rows: 24 });
    expect(ids).not.toContain(next);
  });

  it("gives its attachments back when it is disposed, and ends nothing on the computer", async () => {
    const slots = createAttachmentSlots(1);
    const { host, cores } = start(script(), { slots });
    await host.attach("t7", { cols: 80, rows: 24 });
    host.dispose();
    expect(cores[0]!.socket.destroyed).toBe(true);
    expect(slots.acquire()).not.toBeNull();
    expect(cores[0]!.sent.calls.some((call) => call.method === "terminal.kill")).toBe(false);
    await expect(host.list()).rejects.toThrow();
  });

  it("destroys a stream that opens after the host was disposed", async () => {
    let release!: (socket: HcSocket) => void;
    const late = fakeCore({ hello: { result: REMOTE_HELLO } });
    const { host } = start(script(), { open: () => new Promise<HcSocket>((resolve) => { release = resolve; }) });
    const pending = host.list();
    host.dispose();
    release(late.socket);
    await expect(pending).rejects.toThrow();
    expect(late.socket.destroyed).toBe(true);
  });

  it("destroys a stream still waiting for the handshake when the host is disposed", async () => {
    const silent = new EventEmitter() as EventEmitter & HcSocket & { destroyed: boolean };
    silent.destroyed = false;
    silent.write = () => undefined;
    silent.destroy = () => { silent.destroyed = true; };
    const { host } = start(script(), { open: async () => silent });
    const pending = host.list();
    await vi.waitFor(() => expect(silent.listenerCount("data")).toBeGreaterThan(0));
    host.dispose();
    expect(silent.destroyed).toBe(true);
    await expect(pending).rejects.toThrow();
  });
});

// The real herdr-core, reached the way the SSH transport will reach it: the
// stdin and stdout of `herdr-core connect`. A second, plain `hc` client stands
// in for the Herdr app. Runs where a supported binary is installed (or
// MATRIX_DESKTOP_HC_PATH names one); set MATRIX_DESKTOP_HC_REQUIRED=1 to fail
// instead of skip. The scripted suite above always runs.
const candidates = [process.env.MATRIX_DESKTOP_HC_PATH, join(homedir(), ".local/bin/hc")].filter((path): path is string => !!path);
const binary = candidates.find((path) => {
  try {
    const version = existsSync(path) ? execFileSync(path, ["--version"], { encoding: "utf8", timeout: 3_000 }).trim().split(" ").pop() ?? "" : "";
    return acceptsRemoteCore({ ...REMOTE_HELLO, version });
  } catch (error: unknown) {
    console.warn("herdr-core probe failed:", error instanceof Error ? error.name : "UnknownError");
    return false;
  }
});
if (process.env.MATRIX_DESKTOP_HC_REQUIRED === "1" && !binary) throw new Error("a supported herdr-core is required for this lane");

(binary ? describe : describe.skip)("herdr sessions on the real herdr-core, shared with a second client", () => {
  // A short path: Unix sockets cannot live under a long temporary directory.
  const root = binary ? mkdtempSync("/tmp/mxr-") : "";
  // The "computer": its own state, sockets and session, apart from any herdr the developer runs.
  const env = { HOME: root, PATH: "/usr/bin:/bin", XDG_STATE_HOME: join(root, "s"), XDG_CONFIG_HOME: join(root, "c"), XDG_RUNTIME_DIR: join(root, "r"), HC_SESSION: "mxr" };
  const other = (...args: string[]) => execFileSync(binary!, ["--json", ...args], { env, encoding: "utf8", timeout: 20_000 });
  const outputs = new Map<number, string>();
  const closed: number[] = [];
  const sink = {
    output: (id: number, data: string) => { outputs.set(id, (outputs.get(id) ?? "") + data); host.acknowledge(id, 1); },
    closed: (id: number) => { closed.push(id); },
  };
  const open = async (): Promise<HcSocket> => {
    const child = spawn(binary!, ["connect"], { env, stdio: ["pipe", "pipe", "ignore"] });
    const socket = new EventEmitter() as EventEmitter & HcSocket;
    child.stdout.on("data", (chunk: Buffer) => socket.emit("data", chunk));
    child.on("error", (error) => socket.emit("error", error));
    child.on("close", () => socket.emit("close"));
    socket.write = (data) => child.stdin.write(data);
    socket.destroy = () => { child.stdin.end(); child.kill(); };
    return socket;
  };
  const until = (read: () => boolean) => vi.waitFor(() => { if (!read()) throw new Error("waiting"); }, { timeout: 15_000, interval: 50 });
  const host = createHerdrSessionHost({ open }, sink);
  let mine = "";

  beforeAll(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterAll(() => {
    host.dispose();
    try { other("server", "stop"); }
    catch (error: unknown) { console.error("test core stop failed", error instanceof Error ? error.name : error); }
    rmSync(root, { recursive: true, force: true });
  });

  it("starts a terminal the second client can see, read and type into", async () => {
    const created = await host.create({ cols: 100, rows: 30 });
    expect(created).toMatch(/^t[0-9]+$/);
    mine = created!;
    expect(JSON.parse(other("ls")).terminals.map((terminal: { address: string }) => terminal.address)).toEqual([mine]);

    const attachId = await host.attach(mine, { cols: 100, rows: 30 });
    host.input(attachId, "echo APP_$((40+2))\r", false);
    await until(() => (outputs.get(attachId) ?? "").includes("APP_42"));
    expect(other("read", mine)).toContain("APP_42");
    other("send", mine, "echo OTHER_$((1+1))");
    await until(() => (outputs.get(attachId) ?? "").includes("OTHER_2"));
    host.detach(attachId);
  }, 120_000);

  it("lists and ends a terminal the second client started, and sees its own ended by that client", async () => {
    const theirs = JSON.parse(other("run", "--bg", "sleep 300")).address as string;
    expect((await host.list()).map((terminal) => terminal.id).sort()).toEqual([mine, theirs].sort());
    await host.kill(theirs);
    expect(JSON.parse(other("ls")).terminals.map((terminal: { address: string }) => terminal.address)).toEqual([mine]);

    const attachId = await host.attach(mine, { cols: 100, rows: 30 });
    other("kill", mine);
    await until(() => closed.includes(attachId));
    expect(await host.list()).toEqual([]);
  }, 60_000);
});
