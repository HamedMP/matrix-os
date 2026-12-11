import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalTerminalEvents } from "@desktop/main/local-terminals/hc-events";
import { LocalTerminalFactSchema } from "@desktop/shared/local-terminals";
import type { LocalTerminalFact } from "@matrix-os/ui/terminal-status-sidebar";

// Spec 2706 layer 4: the Terminal window learns local terminal status from
// herdr-core's `events.subscribe` instead of listing every 3 seconds.

class PlainCore extends EventEmitter {
  lines: Array<Record<string, unknown>> = [];
  destroyed = false;
  write(data: Buffer | string) {
    for (const line of String(data).split("\n").filter(Boolean)) this.lines.push(JSON.parse(line) as Record<string, unknown>);
    return true;
  }
  destroy() { this.destroyed = true; }
  send(value: unknown) { this.emit("data", Buffer.from(`${JSON.stringify(value)}\n`)); }
  hello(version = "0.1.19") { this.send({ id: 1, jsonrpc: "2.0", result: { version, generation: 1, framed: false, features: ["events"] } }); }
  snapshot(terminals: unknown[], seq = 10) { this.send({ id: 2, jsonrpc: "2.0", result: { channel: null, seq, terminals } }); }
  event(type: string, terminal: string, data: unknown, seq = 11) { this.send({ jsonrpc: "2.0", method: "event", params: { type, terminal, data, seq } }); }
}

const terminal = (address: string, overrides: Record<string, unknown> = {}) => ({
  address, argv: ["zsh", "-l"], cols: 80, rows: 24, created_ms: 1_000, cwd: "/Users/me", labels: {},
  name: null, parent: null, state: "live", status: null, status_ms: null, title: "zsh", turn: 0, exit_code: null, finished_ms: null,
  ...overrides,
});

function harness(homePath?: string) {
  const cores: PlainCore[] = [];
  const changes: LocalTerminalFact[][] = [];
  const events = createLocalTerminalEvents({
    open: () => { const core = new PlainCore(); cores.push(core); return core; },
    expectedVersion: "0.1.19",
    onChange: (facts) => changes.push(facts),
    now: () => 50_000,
    ...(homePath ? { homePath } : {}),
  });
  return { events, cores, changes, latest: () => changes.at(-1) ?? [] };
}

describe("local terminal events", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("subscribes after a plain handshake and turns the snapshot into facts", async () => {
    const h = harness();
    h.events.start();
    const core = h.cores[0]!;
    expect(core.lines[0]).toMatchObject({ id: 1, method: "hello", params: {} });
    core.hello();
    expect(core.lines[1]).toMatchObject({ id: 2, method: "events.subscribe", params: {} });
    core.snapshot([
      terminal("t1", { status: { state: "done", app: "claude-code" }, status_ms: 2_000, turn: 3, labels: { "herdr.seen": "3", "matrix.title": "Review" } }),
      terminal("t2", { parent: "t1", status: { state: "working" }, status_ms: 3_000, title: "helper" }),
      terminal("t3", { state: "finished", exit_code: 4, finished_ms: 4_000, labels: { "matrix.agent": "codex" } }),
    ]);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()).toEqual([
      { id: "t1", createdAtMs: 1_000, launch: { cwd: "/Users/me" }, title: "Review", terminalName: "Review", status: "done", statusAt: 2_000, turn: 3, seenTurn: 3, finished: false, agent: "claude", folder: "/Users/me" },
      { id: "t2", createdAtMs: 1_000, launch: { cwd: "/Users/me" }, title: "helper", status: "working", statusAt: 3_000, turn: 0, seenTurn: null, finished: false, parent: "t1", folder: "/Users/me" },
      { id: "t3", createdAtMs: 1_000, launch: { cwd: "/Users/me" }, title: "zsh", status: null, statusAt: 4_000, turn: 0, seenTurn: null, finished: true, finishedSeen: false, agent: "codex", folder: "/Users/me" },
    ]);
  });

  it("keeps exact SSH address and core creation time through the IPC schema and replaces it on reuse", async () => {
    const h = harness();
    h.events.start();
    const core = h.cores[0]!;
    core.hello();
    core.snapshot([terminal("vps/t1", { status_ms: 2_000 }), terminal("t1", { created_ms: null, status_ms: 2_000 })]);
    await vi.advanceTimersByTimeAsync(100);
    expect(LocalTerminalFactSchema.parse(h.events.fact("vps/t1"))).toMatchObject({ id: "vps/t1", createdAtMs: 1_000 });
    expect(LocalTerminalFactSchema.parse(h.events.fact("t1"))).not.toHaveProperty("createdAtMs");
    core.event("removed", "vps/t1", {});
    core.event("created", "vps/t1", terminal("vps/t1", { created_ms: 3_000 }), 12);
    await vi.advanceTimersByTimeAsync(100);
    expect(LocalTerminalFactSchema.parse(h.events.fact("vps/t1"))).toMatchObject({ id: "vps/t1", createdAtMs: 3_000 });
    core.event("restarted", "vps/t1", terminal("vps/t1", { created_ms: 0 }), 13);
    await vi.advanceTimersByTimeAsync(100);
    expect(LocalTerminalFactSchema.parse(h.events.fact("vps/t1"))).not.toHaveProperty("createdAtMs");
  });

  it("reads the core's launch origin without inferring it from a later foreground folder", async () => {
    const h = harness();
    h.events.start();
    const core = h.cores[0]!;
    core.hello();
    core.snapshot([
      terminal("t1", { cwd: "/Users/me/project/src", labels: { "matrix.launch.repo": "github.com/owner/factory" } }),
      terminal("vps/t1", { cwd: "/home/operator", labels: { "matrix.launch.repo": "https://bad.example/private" } }),
      terminal("t2", { cwd: "../relative", foreground: { cwd: "/Users/me/project" } }),
    ]);
    core.event("foreground", "t1", { name: "zsh", cwd: "/Users/me/other" });
    await vi.advanceTimersByTimeAsync(100);
    expect(LocalTerminalFactSchema.parse(h.events.fact("t1"))).toMatchObject({
      createdAtMs: 1_000, launch: { cwd: "/Users/me/project/src", repoKey: "github.com/owner/factory" },
    });
    expect(LocalTerminalFactSchema.parse(h.events.fact("vps/t1")).launch).toEqual({ cwd: "/home/operator" });
    expect(LocalTerminalFactSchema.parse(h.events.fact("t2"))).not.toHaveProperty("launch");
  });

  // Fault detected (Greptile, #3566): an app named like an Object property ("constructor") gave a
  // function as the agent, which failed validation and stopped every local status update.
  it("ignores an app name that is not one of the known agents", async () => {
    const h = harness();
    h.events.start();
    const core = h.cores[0]!;
    core.hello();
    core.snapshot([terminal("t1", { status: { state: "working", app: "constructor" }, status_ms: 1_000 })]);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()?.[0]?.agent).toBeUndefined();
    expect(h.latest()?.[0]?.status).toBe("working");
  });

  it("shows what runs in a terminal and where, from its foreground program", async () => {
    const h = harness();
    h.events.start();
    h.cores[0]!.hello();
    h.cores[0]!.snapshot([terminal("t1", { foreground: { name: "claude", cwd: "/Users/me/projects/app/web" } })]);
    h.cores[0]!.event("foreground", "t1", { name: "node\u001b", cwd: "/Users/me/projects/app" });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]).toMatchObject({ program: "node", folder: "…/projects/app" });
  });

  it("projects an active report for the matching native and SSH foreground, then drops it on loss or settle", async () => {
    const h = harness();
    h.events.start();
    const core = h.cores[0]!;
    core.hello();
    const report = { state: "blocked", app: "claude-code", title: "Review changes", msg: "Wants to edit 3 files" };
    core.snapshot([
      terminal("t1", { status: report, foreground: { name: "claude" } }),
      terminal("ci/t1", { status: report, foreground: { name: "claude" } }),
      terminal("ci/t2", { status: report, foreground: { name: "zsh" } }),
    ]);
    await vi.advanceTimersByTimeAsync(100);
    const fact = (id: string) => h.latest().find((item) => item.id === id);
    const expected = { text: "Wants to edit 3 files", source: "program-report", state: "blocked" };
    expect(fact("t1")).toHaveProperty("currentAction", expected);
    expect(fact("ci/t1")).toHaveProperty("currentAction", expected);
    expect(fact("ci/t2")).not.toHaveProperty("currentAction");

    core.event("lost", "ci/t1", {}, 11);
    core.event("status", "t1", { status: { ...report, state: "done" } }, 12);
    await vi.advanceTimersByTimeAsync(100);
    expect(fact("ci/t1")).not.toHaveProperty("currentAction");
    expect(fact("t1")).not.toHaveProperty("currentAction");
  });

  it("requires a fresh foreground before restoring action after an unknown observation", async () => {
    const h = harness();
    h.events.start();
    const core = h.cores[0]!;
    core.hello();
    const report = { state: "working", app: "codex", msg: "Running tests" };
    core.snapshot([terminal("ci/t1", { status: report, foreground: { name: "codex" } })]);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]?.currentAction?.text).toBe("Running tests");

    core.event("foreground", "ci/t1", { cwd: "/tmp" }, 11);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]?.currentAction).toBeUndefined();
    core.event("status", "ci/t1", { status: report }, 12);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]?.currentAction).toBeUndefined();

    core.event("foreground", "ci/t1", { name: "codex" }, 13);
    core.event("status", "ci/t1", { status: { ...report, msg: "Checking results" } }, 14);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]?.currentAction?.text).toBe("Checking results");
  });

  it("keeps native tab location, explicit terminal name and agent session title separate from OSC titles", async () => {
    const h = harness();
    h.events.start();
    const core = h.cores[0]!;
    core.hello();
    core.snapshot([
      terminal("t1", { title: "me@local:~", labels: { "matrix.title": "folder-2", "matrix.title.source": "folder" } }),
      terminal("vps/t1", { title: "me@vps:~", name: "review", labels: { "herdr.space": "work", "herdr.tab": "work-tab", where: "Work / Terminal A" },
        status: { state: "working", app: "claude-code", title: "Agent session" },
        foreground: { name: "node", argv: ["node", "/tools/claude"] } }),
    ]);
    await vi.advanceTimersByTimeAsync(100);
    const native = h.latest().find((fact) => fact.id === "t1");
    const remote = () => h.latest().find((fact) => fact.id === "vps/t1");
    expect(native).not.toHaveProperty("terminalName");
    expect(native).not.toHaveProperty("tab");
    expect(native).not.toHaveProperty("space");
    expect(native).not.toHaveProperty("agentSessionTitle");
    expect(remote()).toMatchObject({ terminalName: "review", space: { id: "work", name: "Work" },
      tab: { id: "work-tab", name: "Terminal A" }, agentSessionTitle: "Agent session", foreground: { name: "node", agent: "claude" } });
    expect(remote()?.foreground).not.toHaveProperty("argv");

    core.event("title", "vps/t1", { title: "next@vps:/somewhere" });
    core.event("labels", "vps/t1", { labels: { "matrix.title": "Renamed", "matrix.title.source": "user",
      "herdr.space": "work", "herdr.tab": "work-tab", where: "Work / Renamed tab" } });
    core.event("foreground", "vps/t1", { name: "bash" });
    core.event("status", "vps/t1", { status: { state: "idle", app: "unknown", title: "Other prompt" } });
    await vi.advanceTimersByTimeAsync(100);
    expect(remote()).toMatchObject({ terminalName: "Renamed", tab: { id: "work-tab", name: "Renamed tab" }, foreground: { name: "bash" } });
    expect(remote()?.foreground).not.toHaveProperty("agent");
    expect(remote()).not.toHaveProperty("agentSessionTitle");

    core.event("foreground", "vps/t1", { name: "codex" });
    core.event("status", "vps/t1", { status: { state: "working", app: "codex", title: "Codex session" } });
    await vi.advanceTimersByTimeAsync(100);
    expect(remote()).toMatchObject({ agent: "codex", program: "codex",
      foreground: { name: "codex", agent: "codex" }, agentSessionTitle: "Codex session" });

    core.event("lost", "vps/t1", {});
    await vi.advanceTimersByTimeAsync(100);
    expect(remote()?.foreground).toBeNull();
    expect(remote()).not.toHaveProperty("agentSessionTitle");
    expect(remote()?.tab?.id).toBe("work-tab");
    core.event("foreground", "vps/t1", { name: "bash" });
    await vi.advanceTimersByTimeAsync(100);
    expect(remote()?.foreground).toEqual({ name: "bash" });
  });

  it("reports the exact current local folder without applying this computer's home to SSH terminals", async () => {
    const h = harness("/Users/me");
    h.events.start();
    const core = h.cores[0]!;
    core.hello();
    core.snapshot([
      terminal("t1", { foreground: { cwd: "/Users/me/projects/two  spaces" } }),
      terminal("vps/t1", { foreground: { cwd: "/Users/me/projects/ssh" } }),
    ]);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest().find((fact) => fact.id === "t1")).toHaveProperty("currentFolder", {
      cwd: "projects/two  spaces", updatedAt: new Date(50_000).toISOString(),
    });
    expect(h.latest().find((fact) => fact.id === "vps/t1")).not.toHaveProperty("currentFolder");

    core.event("foreground", "t1", { cwd: "/Users/me" });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest().find((fact) => fact.id === "t1")).toHaveProperty("currentFolder.cwd", "");

    core.event("foreground", "t1", { cwd: "/tmp" });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest().find((fact) => fact.id === "t1")).not.toHaveProperty("currentFolder");
  });

  // Hamed, 2026-11-22: a terminal's name follows its agent's title (OSC title) unless the person renamed it.
  it("follows the program's title live, and keeps a name the person gave it", async () => {
    const h = harness();
    h.events.start();
    const core = h.cores[0]!;
    core.hello();
    core.snapshot([terminal("t1", { title: "zsh" }), terminal("t2", { title: "zsh", labels: { "matrix.title": "Deploy" } })]);
    core.event("title", "t1", { title: "Matrix desktop and web feature parity" });
    core.event("title", "t2", { title: "Claude Code" });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest().map((fact) => [fact.id, fact.title])).toEqual([["t1", "Matrix desktop and web feature parity"], ["t2", "Deploy"]]);
    // Renaming takes over from the program's title.
    core.event("labels", "t1", { labels: { "matrix.title": "Parity" } });
    core.event("title", "t1", { title: "Something else" });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest().find((fact) => fact.id === "t1")?.title).toBe("Parity");
  });

  it("applies events in order: status, turn, labels, finished, removed, created", async () => {
    const h = harness();
    h.events.start();
    const core = h.cores[0]!;
    core.hello();
    core.snapshot([terminal("t1")]);
    core.event("status", "t1", { status: { state: "blocked", msg: "approve\u0007 v2?\u202e" }, reported: true });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]).toMatchObject({ status: "blocked", statusMessage: "approve v2?" });
    core.event("status", "t1", { status: { state: "working" }, reported: true });
    core.event("status", "t1", { status: { state: "done" }, reported: true });
    core.event("turn", "t1", { turn: 1 });
    core.event("labels", "t1", { labels: { "herdr.seen": "1" } });
    core.event("created", "t9", terminal("t9", { title: "new" }));
    core.event("finished", "t9", { exit_code: 0, finished_ms: 60_000, reason: "exited" });
    core.event("title", "t9", { title: "renamed" });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()).toEqual([
      expect.objectContaining({ id: "t1", status: "done", statusAt: 50_000, turn: 1, seenTurn: 1 }),
      expect.objectContaining({ id: "t9", title: "renamed", finished: true, statusAt: 60_000, status: null }),
    ]);
    core.event("removed", "t9", {});
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest().map((fact) => fact.id)).toEqual(["t1"]);
  });

  it("preserves a bare local parent on a mirrored SSH terminal", async () => {
    const h = harness();
    h.events.start();
    h.cores[0]!.hello();
    h.cores[0]!.snapshot([terminal("vps/t4", { parent: "t2" })]);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()).toEqual([expect.objectContaining({ id: "vps/t4", parent: "t2" })]);
  });

  it("preserves core-localized SSH parents in the snapshot and lifecycle events", async () => {
    const h = harness();
    h.events.start();
    const core = h.cores[0]!;
    core.hello();
    core.snapshot([terminal("vps/t4", { parent: "vps/t2" })]);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]?.parent).toBe("vps/t2");

    core.event("created", "vps/t5", terminal("vps/t5", { parent: "vps/t2" }));
    core.event("restarted", "vps/t4", terminal("vps/t4", { parent: "other/t2" }));
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest().map(({ id, parent }) => [id, parent])).toEqual([
      ["vps/t4", "other/t2"], ["vps/t5", "vps/t2"],
    ]);
  });

  it("omits invalid and self-referencing parent addresses", async () => {
    const h = harness();
    h.events.start();
    const core = h.cores[0]!;
    core.hello();
    core.snapshot([
      terminal("vps/t4", { parent: "vps/vps/t2" }),
      terminal("vps/t5", { parent: "vps/t5" }),
      terminal("t2", { parent: "t2" }),
    ]);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest().map(({ id, parent }) => [id, parent])).toEqual([
      ["vps/t4", undefined], ["vps/t5", undefined], ["t2", undefined],
    ]);
  });

  it("drops terminals it cannot read and strips control characters from titles", async () => {
    const h = harness();
    h.events.start();
    h.cores[0]!.hello();
    h.cores[0]!.snapshot([terminal("../etc"), terminal("t5", { title: "a\u001b[31mb‮" }), { address: "t6" }]);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()).toEqual([expect.objectContaining({ id: "t5", title: "a[31mb" })]);
  });

  it("refuses a core of another version without subscribing", () => {
    const h = harness();
    h.events.start();
    h.cores[0]!.hello("0.2.0");
    expect(h.cores[0]!.lines.map((line) => line.method)).toEqual(["hello"]);
    expect(h.cores[0]!.destroyed).toBe(true);
  });

  it("reconnects with backoff after a drop, and resubscribes after missing events", async () => {
    const h = harness();
    h.events.start();
    h.cores[0]!.hello();
    h.cores[0]!.snapshot([terminal("t1")]);
    h.cores[0]!.emit("close");
    await vi.advanceTimersByTimeAsync(999);
    expect(h.cores).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.cores).toHaveLength(2);
    h.cores[1]!.hello();
    h.cores[1]!.snapshot([terminal("t1")]);
    h.cores[1]!.send({ jsonrpc: "2.0", method: "missed", params: { seq: 40 } });
    expect(h.cores[1]!.destroyed).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.cores).toHaveLength(3);
  });

  it.each(["t1", "ci/t1"])("keeps %s foreground unavailable until a fresh process is observed", async (address) => {
    const h = harness();
    h.events.start();
    const labels = { "matrix.agent": "codex" };
    const core = h.cores[0]!;
    core.hello();
    core.snapshot([terminal(address, { labels, foreground: { name: "codex" } })]);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]?.foreground).toEqual({ name: "codex", agent: "codex" });

    core.event("foreground", address, { cwd: "/tmp" });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]).toMatchObject({ id: address, agent: "codex", foreground: null });

    core.event("status", address, { status: { state: "working", app: "codex", title: "Checking tests" } }, 12);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]).toMatchObject({ agentSessionTitle: "Checking tests", foreground: null });

    core.event("foreground", address, { name: "codex" }, 13);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]?.foreground).toEqual({ name: "codex", agent: "codex" });

    core.emit("close");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.latest()[0]).toMatchObject({ id: address, agent: "codex", foreground: null });
    const reconnected = h.cores[1]!;
    reconnected.hello();
    reconnected.snapshot([terminal(address, { labels })]);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]).toMatchObject({ id: address, agent: "codex", foreground: null });

    reconnected.event("foreground", address, { name: "bash" });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]?.foreground).toEqual({ name: "bash" });

    const processes = [
      [{ name: "claude-code" }, "claude"],
      [{ name: "node", argv: ["node", "/tools/codex.js"] }, "codex"],
      [{ name: "agy" }, "antigravity"],
      [{ name: "opencode" }, "opencode"],
      [{ name: "node", argv: ["node", "/tools/pi.js"] }, "pi"],
    ] as const;
    for (const [index, [foreground, agent]] of processes.entries()) {
      reconnected.event("foreground", address, foreground, 12 + index);
      await vi.advanceTimersByTimeAsync(100);
      expect(LocalTerminalFactSchema.parse(h.latest()[0]).foreground).toEqual({ name: foreground.name, agent });
    }

    reconnected.emit("close");
    await vi.advanceTimersByTimeAsync(1_000);
    const reused = h.cores[2]!;
    reused.hello();
    reused.snapshot([terminal(address, { created_ms: 2_000, labels: { "matrix.agent": "claude" } })]);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.latest()[0]).toMatchObject({ id: address, agent: "claude" });
    expect(h.latest()[0]).not.toHaveProperty("foreground");
  });

  it("reconnects when the core goes silent past its heartbeat", async () => {
    const h = harness();
    h.events.start();
    h.cores[0]!.hello();
    h.cores[0]!.snapshot([]);
    await vi.advanceTimersByTimeAsync(44_000);
    h.cores[0]!.send({ jsonrpc: "2.0", method: "heartbeat", params: { seq: 10 } });
    await vi.advanceTimersByTimeAsync(44_000);
    expect(h.cores[0]!.destroyed).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.cores[0]!.destroyed).toBe(true);
  });

  it("refuses a line longer than its cap", () => {
    const h = harness();
    h.events.start();
    h.cores[0]!.emit("data", Buffer.alloc(17 * 1024 * 1024, 0x61));
    expect(h.cores[0]!.destroyed).toBe(true);
  });

  it("stops for good: no reconnect, no more changes", async () => {
    const h = harness();
    h.events.start();
    h.cores[0]!.hello();
    h.events.stop();
    expect(h.cores[0]!.destroyed).toBe(true);
    h.cores[0]!.emit("close");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.cores).toHaveLength(1);
    expect(h.events.facts()).toEqual([]);
  });
});
