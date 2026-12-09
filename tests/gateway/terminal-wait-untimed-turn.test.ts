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

function mounted(script: (now: number) => Entry) {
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
    writeInput: async (_ref: unknown, data: string) => { writes.push(data); },
    listAgentStatuses: async () => [{ ref, source: "osc" as const, ...script(now) }],
  };
  const status = createTerminalAgentStatusSource({ runtime, now: () => now, ttlMs: 0 });
  const verbs = createTerminalAgentVerbs({
    runtime: runtime as never,
    inputActivity: createTerminalInputActivity({ now: () => now }),
    agentStatus: async (target) => (await status.get(target))?.status,
    onSent: (target) => status.noteSent?.(target),
    beforeSend: async (target) => { await status.prepareSend?.(target); },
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

  it("without a known turn, an untimed stop never ends the wait", async () => {
    const m = mounted(() => ({ status: "done" }));
    await m.verbs.send(ref, { text: "go" });
    expect(m.status.sentTurn?.(ref)).toBeUndefined();
    await expect(m.waiter.wait(ref, { timeoutMs: 30_000 })).resolves.toMatchObject({ reason: "timeout" });
  });
});
