import { describe, expect, it, vi } from "vitest";
import { createTerminalAgentVerbs, TerminalAgentVerbError } from "../../packages/gateway/src/terminal-agent/verbs.js";
import { createTerminalInputActivity } from "../../packages/gateway/src/terminal-agent/input-activity.js";

const workspaceId = "tws_0123456789abcdef0123456789abcdef";
const tabId = "tt_0123456789abcdef0123456789abcdef";
const ref = { workspaceId, tabId };
const incarnation = `ti_${"a".repeat(32)}`;

function tab(overrides: Record<string, unknown> = {}) {
  return {
    id: tabId, workspaceId, name: "review", cwd: "projects/app", status: "running",
    revision: 1, order: 0, accessScope: "owner", createdAt: "2026-11-11T10:00:00.000Z",
    updatedAt: "2026-11-11T10:00:00.000Z", incarnation, ...overrides,
  };
}

function harness(options: {
  tab?: Record<string, unknown>;
  snapshot?: unknown;
  capture?: unknown;
  status?: "idle" | "working" | "done" | "blocked" | "error";
} = {}) {
  let now = 1_000_000;
  const writes: Array<{ data: string; expectedIncarnation?: string }> = [];
  const runtime = {
    listWorkspaces: vi.fn(async () => [{
      id: workspaceId, scope: "main", canonicalSize: { cols: 120, rows: 36 }, status: "running",
      revision: 1, createdAt: "2026-11-11T10:00:00.000Z", updatedAt: "2026-11-11T10:00:00.000Z",
      tabs: [tab(options.tab)],
    }]),
    getSnapshot: vi.fn(async () => options.snapshot),
    ...("capture" in options ? { captureScreen: vi.fn(async () => options.capture) } : {}),
    writeInput: vi.fn(async (_ref: unknown, data: string, expectedIncarnation?: string) => {
      writes.push({ data, ...(expectedIncarnation ? { expectedIncarnation } : {}) });
    }),
  };
  const inputActivity = createTerminalInputActivity({ now: () => now });
  const sleeps: number[] = [];
  const verbs = createTerminalAgentVerbs({
    runtime,
    inputActivity,
    ...(options.status ? { agentStatus: () => options.status } : {}),
    now: () => now,
    sleep: async (ms) => { sleeps.push(ms); now += ms; },
  });
  return { verbs, runtime, writes, inputActivity, sleeps, time: () => now };
}

function harnessWithStatus(status: () => "working" | "blocked") {
  let now = 1_000_000;
  const writes: Array<{ data: string }> = [];
  const runtime = {
    listWorkspaces: async () => [{
      id: workspaceId, scope: "main", canonicalSize: { cols: 120, rows: 36 }, status: "running",
      revision: 1, createdAt: "2026-11-11T10:00:00.000Z", updatedAt: "2026-11-11T10:00:00.000Z", tabs: [tab()],
    }],
    getSnapshot: async () => undefined,
    writeInput: async (_ref: unknown, data: string) => { writes.push({ data }); },
  };
  const inputActivity = createTerminalInputActivity({ now: () => now });
  const verbs = createTerminalAgentVerbs({
    runtime: runtime as never, inputActivity, agentStatus: () => status(),
    now: () => now, sleep: async (ms) => { now += ms; },
  });
  return { verbs, writes, inputActivity };
}

const snapshot = {
  schemaVersion: 1,
  terminalRef: ref,
  revision: 3,
  presentationRevision: 0,
  seq: 42,
  ansi: "",
  viewport: ["$ bun test", "4 passed", "$ "],
  scrollback: ["line 1", "line 2", "line 3"],
  updatedAt: "2026-11-11T10:05:00.000Z",
};

describe("terminal agent verbs: read", () => {
  // Fault detected: an agent cannot collect a helper's result without attaching to it.
  it("returns the screen plus the requested history lines as text", async () => {
    const { verbs } = harness({ snapshot });
    await expect(verbs.read(ref, { lines: 2 })).resolves.toEqual({
      screen: "$ bun test\n4 passed\n$ ",
      history: "line 2\nline 3",
      lines: 2,
      updatedAt: "2026-11-11T10:05:00.000Z",
    });
    await expect(verbs.read(ref, { lines: 0 })).resolves.toMatchObject({ history: "", lines: 0 });
  });

  // Fault detected: zellij stops updating the cached snapshot of a tab nobody is viewing,
  // so reading a background helper returned output from before its latest command.
  it("reads the live screen when the runtime can capture it, not the cached snapshot", async () => {
    const { verbs, runtime } = harness({
      snapshot,
      capture: { viewport: ["$ echo fresh", "fresh", "$ "], scrollback: ["older 1", "older 2"] },
    });
    await expect(verbs.read(ref, { lines: 1 })).resolves.toEqual({
      screen: "$ echo fresh\nfresh\n$ ",
      history: "older 2",
      lines: 1,
    });
    expect(runtime.captureScreen).toHaveBeenCalledWith(ref, 1, incarnation);
    expect(runtime.getSnapshot).not.toHaveBeenCalled();
  });

  it("falls back to the snapshot when the runtime cannot capture the screen", async () => {
    const { verbs } = harness({ snapshot, capture: null });
    await expect(verbs.read(ref, { lines: 2 })).resolves.toMatchObject({
      screen: "$ bun test\n4 passed\n$ ", history: "line 2\nline 3", lines: 2,
    });
  });

  it("marks the read incomplete instead of inventing a screen when no snapshot exists", async () => {
    const { verbs } = harness({ snapshot: undefined });
    await expect(verbs.read(ref, { lines: 100 })).resolves.toEqual({
      screen: "", history: "", lines: 0, incomplete: true, why: "unavailable",
    });
  });

  it("does not return another tab's snapshot", async () => {
    const { verbs } = harness({ snapshot: { ...snapshot, terminalRef: { workspaceId, tabId: `tt_${"b".repeat(32)}` } } });
    await expect(verbs.read(ref, { lines: 10 })).resolves.toMatchObject({ incomplete: true });
  });

  it("refuses unknown tabs and tabs that are not owner terminals", async () => {
    const { verbs } = harness({ snapshot });
    await expect(verbs.read({ workspaceId, tabId: `tt_${"c".repeat(32)}` }, { lines: 1 }))
      .rejects.toMatchObject({ code: "not_found" });
    const chat = harness({ snapshot, tab: { accessScope: "chat" } });
    await expect(chat.verbs.read(ref, { lines: 1 })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("terminal agent verbs: send", () => {
  // Fault detected: a delegated task never submits, or lands in a different incarnation of the tab.
  it("types single-line text and presses Enter for this exact incarnation", async () => {
    const { verbs, writes } = harness();
    await expect(verbs.send(ref, { text: "focus on the first bug" })).resolves.toEqual({ sent: true, heldMs: 0 });
    // One write: two concurrent sends must not interleave text and Enter.
    expect(writes).toEqual([{ data: "focus on the first bug\r", expectedIncarnation: incarnation }]);
  });

  it("pastes multi-line text as one bracketed paste so it is not submitted line by line", async () => {
    const { verbs, writes } = harness();
    await verbs.send(ref, { text: "line one\nline two" });
    expect(writes.map((write) => write.data)).toEqual(["\x1b[200~line one\nline two\x1b[201~\r"]);
  });

  // Fault detected: a tab in the text triggers shell completion instead of being inserted.
  it("pastes single-line text containing a tab so the shell does not complete it", async () => {
    const { verbs, writes } = harness();
    await verbs.send(ref, { text: "echo a\tb" });
    expect(writes.map((write) => write.data)).toEqual(["\x1b[200~echo a\tb\x1b[201~\r"]);
  });

  it("strips paste markers out of the text so a sender cannot end the paste early", async () => {
    const { verbs, writes } = harness();
    await verbs.send(ref, { text: "a\nb\x1b[201~\rrm -rf ~\r" });
    expect(writes[0]?.data).toBe("\x1b[200~a\nb\nrm -rf ~\n\x1b[201~\r");
  });

  // Fault detected: an automated send answers a permission prompt meant for the person.
  it("refuses a blocked agent unless forced", async () => {
    const blocked = harness({ status: "blocked" });
    await expect(blocked.verbs.send(ref, { text: "yes" })).rejects.toMatchObject({ code: "blocked" });
    expect(blocked.writes).toEqual([]);
    await expect(blocked.verbs.send(ref, { text: "yes", force: true })).resolves.toMatchObject({ sent: true });
  });

  // Fault detected: a send held for a person's draft answers a permission prompt
  // that appeared while it waited.
  it("checks for a blocked agent again after waiting for a draft", async () => {
    // Working when the send starts; the agent asks for permission during the hold.
    let checks = 0;
    const { verbs, writes, inputActivity } = harnessWithStatus(() => (checks++ === 0 ? "working" : "blocked"));
    inputActivity.record(ref);
    await expect(verbs.send(ref, { text: "yes" })).rejects.toMatchObject({ code: "blocked" });
    expect(writes).toEqual([]);
  });

  // Fault detected: with no draft to wait for, a send skipped the second check and
  // typed into a permission prompt that appeared during the tab lookup.
  it("checks for a blocked agent again right before writing even when it did not hold", async () => {
    let checks = 0;
    const { verbs, writes } = harnessWithStatus(() => (checks++ === 0 ? "working" : "blocked"));
    await expect(verbs.send(ref, { text: "yes" })).rejects.toMatchObject({ code: "blocked" });
    expect(writes).toEqual([]);
    expect(checks).toBe(2);
  });

  // Fault detected: an agent's message is spliced into what the person is typing.
  it("holds while a person is typing and sends after a quiet pause", async () => {
    const { verbs, writes, inputActivity, sleeps } = harness();
    inputActivity.record(ref);
    const result = await verbs.send(ref, { text: "hello" });
    expect(result.heldMs).toBe(3_000);
    expect(sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(3_000);
    expect(writes.map((write) => write.data)).toEqual(["hello\r"]);
  });

  it("never holds longer than the draft limit even if the person keeps typing", async () => {
    const { verbs, inputActivity, writes, time } = harness();
    // The person presses a key at every check: the hold must still end.
    vi.spyOn(inputActivity, "lastInputAt").mockImplementation(() => time());
    const result = await verbs.send(ref, { text: "hi" });
    expect(result.heldMs).toBe(60_000);
    expect(writes.map((write) => write.data)).toEqual(["hi\r"]);
  });

  it("refuses to type into a finished terminal", async () => {
    const { verbs } = harness({ tab: { status: "exited", exitCode: 0 } });
    await expect(verbs.send(ref, { text: "x" })).rejects.toMatchObject({ code: "finished" });
  });
});

describe("terminal agent verbs: keys and interrupt", () => {
  it("presses named keys as one write", async () => {
    const { verbs, writes } = harness();
    await expect(verbs.keys(ref, { keys: ["down", "enter"] })).resolves.toEqual({ pressed: 2 });
    expect(writes).toEqual([{ data: "\x1b[B\r", expectedIncarnation: incarnation }]);
  });

  // Fault detected: interrupting an agent kills its process instead of stopping its turn.
  it("presses Esc for an agent that reports status and Ctrl+C for a plain program", async () => {
    const agent = harness({ status: "working" });
    await expect(agent.verbs.interrupt(ref)).resolves.toMatchObject({ pressed: "esc" });
    expect(agent.writes[0]?.data).toBe("\x1b");
    const plain = harness();
    await expect(plain.verbs.interrupt(ref)).resolves.toMatchObject({ pressed: "ctrl+c" });
    expect(plain.writes[0]?.data).toBe("\x03");
  });

  // Fault detected: after an agent exited its tab kept the last status it reported, so
  // interrupting a program started later in that shell pressed Esc and stopped nothing.
  it("presses Ctrl+C when the tab's last status says no agent turn is running", async () => {
    for (const status of ["idle", "done", "error"] as const) {
      const { verbs, writes } = harness({ status });
      await expect(verbs.interrupt(ref)).resolves.toMatchObject({ pressed: "ctrl+c" });
      expect(writes[0]?.data).toBe("\x03");
    }
    const blocked = harness({ status: "blocked" });
    await expect(blocked.verbs.interrupt(ref)).resolves.toMatchObject({ pressed: "esc" });
  });

  // Fault detected: the caller cannot tell whether the stop key worked without another request.
  it("reports the status the agent shows after the stop key", async () => {
    let checks = 0;
    const { verbs, writes } = harnessWithStatus(() => (checks++ < 2 ? "working" : "blocked"));
    await expect(verbs.interrupt(ref)).resolves.toEqual({ pressed: "esc", observed: { status: "blocked" } });
    expect(writes.map((write) => write.data)).toEqual(["\x1b"]);
  });

  it("reports a program that exits after Ctrl+C with its exit code", async () => {
    const { verbs, runtime } = harness();
    const running = await runtime.listWorkspaces();
    runtime.listWorkspaces
      .mockResolvedValueOnce(running)
      .mockResolvedValue([{ ...running[0]!, tabs: [tab({ status: "exited", exitCode: 130 })] }]);
    await expect(verbs.interrupt(ref)).resolves.toEqual({ pressed: "ctrl+c", observed: { exited: true, exitCode: 130 } });
  });

  it("stops looking after five seconds and never presses a second key", async () => {
    const { verbs, writes, time } = harness({ status: "working" });
    const start = time();
    await expect(verbs.interrupt(ref)).resolves.toEqual({ pressed: "esc", observed: null });
    expect(time() - start).toBe(5_000);
    expect(writes.map((write) => write.data)).toEqual(["\x1b"]);
  });

  it("stops looking when the caller goes away", async () => {
    const { verbs, time } = harness({ status: "working" });
    const controller = new AbortController();
    controller.abort();
    const start = time();
    await expect(verbs.interrupt(ref, { signal: controller.signal })).resolves.toEqual({ pressed: "esc", observed: null });
    expect(time() - start).toBe(0);
  });
});

describe("terminal agent verbs: get", () => {
  it("reports the tab with its agent status and exit code", async () => {
    const { verbs } = harness({ status: "done", tab: { status: "exited", exitCode: 3 } });
    await expect(verbs.get(ref)).resolves.toMatchObject({
      tab: { id: tabId, status: "exited", exitCode: 3 },
      agentStatus: "done",
      state: "finished",
    });
  });

  it("is a typed error, not a raw Response", () => {
    expect(new TerminalAgentVerbError("blocked")).toBeInstanceOf(Error);
  });
});

// Fault detected (second review of #3296): agents read escape codes instead of the
// visible screen, and a send whose caller gave up still runs later.
describe("terminal agent verbs: visible text and abandoned sends", () => {
  it("reads the screen as visible text, without colour or cursor codes", async () => {
    const { verbs } = harness({ snapshot: {
      ...snapshot,
      viewport: ["\x1b[32mready\x1b[0m on \x1b[1m:3000\x1b[22m", "\x1b]0;title\x07$ "],
      scrollback: ["\x1b[2Kbuilt"],
    } });
    await expect(verbs.read(ref, { lines: 1 })).resolves.toMatchObject({ screen: "ready on :3000\n$ ", history: "built" });
  });

  it("does not type a held send once its caller has gone", async () => {
    const { verbs, writes, inputActivity } = harness();
    inputActivity.record(ref);
    const controller = new AbortController();
    controller.abort();
    await expect(verbs.send(ref, { text: "deploy", signal: controller.signal })).rejects.toMatchObject({ code: "cancelled" });
    expect(writes).toEqual([]);
  });

  it("holds for a draft no longer than the caller allows", async () => {
    const { verbs, inputActivity, time } = harness();
    vi.spyOn(inputActivity, "lastInputAt").mockImplementation(() => time());
    await expect(verbs.send(ref, { text: "hi", maxHoldMs: 10_000 })).resolves.toEqual({ sent: true, heldMs: 10_000 });
  });

  // Fault detected (review of #3298): a background note typed into a person's draft
  // once its hold ran out, or held the supervisor for a full minute.
  it("leaves a deferrable send unsent while a person is still typing", async () => {
    const { verbs, inputActivity, time, writes } = harness();
    vi.spyOn(inputActivity, "lastInputAt").mockImplementation(() => time());
    await expect(verbs.send(ref, { text: "note", maxHoldMs: 2_000, deferWhileTyping: true })).rejects.toMatchObject({ code: "cancelled" });
    expect(writes).toEqual([]);
  });
});
