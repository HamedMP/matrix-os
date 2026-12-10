// Detects (D58, WS-1 review): after a send, an untimed `done` left over from the
// previous turn ending a wait once the 15 s grace passed. The real status
// source, send verb and waiter are mounted together; only the runtime is faked.
// An untimed stop ends the wait only when herdr-core's turn is past the turn
// recorded at the send; timed reports keep their behaviour.
import { describe, expect, it } from "vitest";
import { createTerminalAgentStatusSource } from "../../packages/gateway/src/terminal-agent/status-source.js";
import { createTerminalAgentVerbs } from "../../packages/gateway/src/terminal-agent/verbs.js";
import { createTerminalWaiter } from "../../packages/gateway/src/terminal-agent/wait.js";
import { createTerminalInputActivity } from "../../packages/gateway/src/terminal-agent/input-activity.js";

const workspaceId = "tws_0123456789abcdef0123456789abcdef";
const tabId = "tt_0123456789abcdef0123456789abcdef";
const ref = { workspaceId, tabId };
const T0 = Date.parse("2026-12-09T18:00:00.000Z");

type Entry = { status: "done" | "working" | "idle" | "blocked" | "error"; reportedAt?: string; turn?: number };

function mounted(script: (now: number) => Entry, hooks: {
  writeInput?: (data: string) => Promise<void>;
  statusRead?: () => Promise<void>;
  sendTurnTimeoutMs?: number;
} = {}) {
  let now = T0;
  const writes: string[] = [];
  const runtime = {
    listWorkspaces: async () => [{
      id: workspaceId, scope: "main", canonicalSize: { cols: 80, rows: 24 }, status: "running", revision: 1,
      createdAt: "2026-12-09T17:00:00.000Z", updatedAt: "2026-12-09T17:00:00.000Z",
      tabs: [{
        id: tabId, workspaceId, name: "agent", cwd: "", revision: 1, order: 0, accessScope: "owner", status: "running",
        incarnation: "inc_1", createdAt: "2026-12-09T17:00:00.000Z", updatedAt: "2026-12-09T17:00:00.000Z",
      }],
    }] as never,
    getSnapshot: async () => ({ terminalRef: ref, viewport: [""], scrollback: [], updatedAt: "2026-12-09T17:00:00.000Z" }),
    writeInput: async (_ref: unknown, data: string) => {
      await hooks.writeInput?.(data);
      writes.push(data);
    },
    listAgentStatuses: async () => {
      await hooks.statusRead?.();
      return [{ ref, source: "osc" as const, ...script(now) }];
    },
  };
  const status = createTerminalAgentStatusSource({ runtime, now: () => now, ttlMs: 0 });
  const verbs = createTerminalAgentVerbs({
    runtime: runtime as never,
    inputActivity: createTerminalInputActivity({ now: () => now }),
    agentStatus: async (target) => (await status.get(target))?.status,
    onSent: (target, turn) => status.noteSent?.(target, turn),
    observeSendTurn: (target) => status.observeSendTurn!(target),
    ...(hooks.sendTurnTimeoutMs !== undefined ? { sendTurnTimeoutMs: hooks.sendTurnTimeoutMs } : {}),
    now: () => now,
  });
  const waiter = createTerminalWaiter({
    runtime: runtime as never, status, now: () => now, sleep: async (ms) => { now += ms; }, pollMs: 500,
  });
  return { verbs, waiter, status, writes, elapsed: () => now - T0, advance: (ms: number) => { now += ms; } };
}

describe("wait after a send, untimed herdr status (D58)", () => {
  it("an untimed pre-send done never ends the wait, even well past the 15 s grace", async () => {
    const m = mounted(() => ({ status: "done", turn: 5 }));
    await m.verbs.send(ref, { text: "run the tests" });
    expect(m.writes).toEqual(["run the tests\r"]);
    expect(m.status.sentTurn?.(ref)).toBe(5);
    await expect(m.waiter.wait(ref, { timeoutMs: 40_000 })).resolves.toMatchObject({ reason: "timeout" });
    expect(m.elapsed()).toBeGreaterThanOrEqual(40_000);
  });

  it("ends on a verifiably later turn, untimed", async () => {
    let sentAt = Number.POSITIVE_INFINITY;
    const m = mounted((now) => now - sentAt >= 20_000 ? { status: "done", turn: 6 } : { status: "done", turn: 5 });
    await m.verbs.send(ref, { text: "run the tests" });
    sentAt = T0 + m.elapsed();
    await expect(m.waiter.wait(ref, { timeoutMs: 60_000 })).resolves.toEqual({ reason: "stopped", status: "done" });
    expect(m.elapsed()).toBeGreaterThanOrEqual(20_000);
    expect(m.elapsed()).toBeLessThan(21_000);
  });

  it("ends on a timed report from after the send", async () => {
    let sentAt = Number.POSITIVE_INFINITY;
    const m = mounted((now) => now - sentAt >= 3_000
      ? { status: "done", reportedAt: new Date(now).toISOString(), turn: 5 }
      : { status: "done", reportedAt: new Date(T0 - 60_000).toISOString(), turn: 5 });
    await m.verbs.send(ref, { text: "go" });
    sentAt = T0 + m.elapsed();
    await expect(m.waiter.wait(ref, { timeoutMs: 60_000 })).resolves.toEqual({ reason: "stopped", status: "done" });
    expect(m.elapsed()).toBeLessThan(4_000);
  });

  it("keeps the grace for a timed pre-send report from an agent that never reports again", async () => {
    const m = mounted(() => ({ status: "done", reportedAt: new Date(T0 - 60_000).toISOString(), turn: 5 }));
    await m.verbs.send(ref, { text: "go" });
    await expect(m.waiter.wait(ref, { timeoutMs: 60_000 })).resolves.toEqual({ reason: "stopped", status: "done" });
    expect(m.elapsed()).toBeGreaterThanOrEqual(15_000);
    expect(m.elapsed()).toBeLessThan(16_000);
  });

  it("a failed second send keeps the first send's time and turn", async () => {
    let turn = 5;
    let failWrites = false;
    const m = mounted(() => ({ status: "done", turn }), {
      writeInput: async () => { if (failWrites) throw new Error("runtime gone"); },
    });
    await m.verbs.send(ref, { text: "first" });
    const firstAt = m.status.sentAt?.(ref);
    expect(m.status.sentTurn?.(ref)).toBe(5);
    turn = 6;
    m.advance(5_000);
    failWrites = true;
    await expect(m.verbs.send(ref, { text: "second" })).rejects.toThrow();
    expect(m.status.sentAt?.(ref)).toBe(firstAt);
    expect(m.status.sentTurn?.(ref)).toBe(5);
  });

  it("a send cancelled while the turn read is slow never writes", async () => {
    const read = Promise.withResolvers<void>();
    let slow = false;
    const m = mounted(() => ({ status: "working", turn: 5 }), { statusRead: () => (slow ? read.promise : Promise.resolve()) });
    const controller = new AbortController();
    slow = true;
    const sending = m.verbs.send(ref, { text: "go", signal: controller.signal });
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    read.resolve();
    await expect(sending).rejects.toMatchObject({ code: "cancelled" });
    expect(m.writes).toEqual([]);
    expect(m.status.sentAt?.(ref)).toBeUndefined();
  });

  it("an agent that blocks while the turn read is slow is not written to", async () => {
    const read = Promise.withResolvers<void>();
    let slow = false;
    let state: Entry["status"] = "working";
    const m = mounted(() => ({ status: state, turn: 5 }), { statusRead: () => (slow ? read.promise : Promise.resolve()) });
    slow = true;
    const sending = m.verbs.send(ref, { text: "go" });
    await new Promise((resolve) => setImmediate(resolve));
    state = "blocked";
    slow = false;
    read.resolve();
    await expect(sending).rejects.toMatchObject({ code: "blocked" });
    expect(m.writes).toEqual([]);
  });

  it("a turn read that never answers is bounded: the send goes through with the turn unknown", async () => {
    let hang = false;
    const m = mounted(() => ({ status: "done", turn: 5 }), {
      statusRead: () => (hang ? new Promise<void>(() => undefined) : Promise.resolve()),
      sendTurnTimeoutMs: 20,
    });
    hang = true;
    const sending = m.verbs.send(ref, { text: "go", force: true });
    await expect(sending).resolves.toMatchObject({ sent: true });
    expect(m.writes).toEqual(["go\r"]);
    expect(m.status.sentTurn?.(ref)).toBeUndefined();
  });

  it("back-to-back sends that sample the same turn: a later untimed done cannot say which send it finished", async () => {
    let turn = 5;
    const m = mounted(() => ({ status: turn === 5 ? "working" : "done", turn }));
    await m.verbs.send(ref, { text: "first", force: true });
    await m.verbs.send(ref, { text: "second", force: true });
    expect(m.status.sentTurn?.(ref)).toBeUndefined();
    turn = 6;
    await expect(m.waiter.wait(ref, { timeoutMs: 30_000 })).resolves.toMatchObject({ reason: "timeout" });
  });

  it("a send after herdr advanced its turn is unambiguous again", async () => {
    let turn = 5;
    const m = mounted(() => ({ status: "done", turn }));
    await m.verbs.send(ref, { text: "first", force: true });
    await m.verbs.send(ref, { text: "second", force: true });
    expect(m.status.sentTurn?.(ref)).toBeUndefined();
    turn = 6;
    await m.verbs.send(ref, { text: "third", force: true });
    expect(m.status.sentTurn?.(ref)).toBe(6);
    turn = 7;
    await expect(m.waiter.wait(ref, { timeoutMs: 30_000 })).resolves.toEqual({ reason: "stopped", status: "done" });
  });

  it("without a known turn, an untimed stop never ends the wait", async () => {
    const m = mounted(() => ({ status: "done" }));
    await m.verbs.send(ref, { text: "go" });
    expect(m.status.sentTurn?.(ref)).toBeUndefined();
    await expect(m.waiter.wait(ref, { timeoutMs: 30_000 })).resolves.toMatchObject({ reason: "timeout" });
  });
});
