// Detects: Main-computer terminals showing every agent as idle, or leaking argv,
// because the runtime only forwarded the 7501 word (spec 2772 agent-status S1).
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTerminalAgentStatusIndex } from "../../packages/terminal-runtime/src/agent-status.js";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { herdrTabIdToAddress, matrixTabLabels } from "../../packages/terminal-runtime/src/herdr-labels.js";

const WS = `matrix-h-${"a".repeat(32)}`;
const adapters: HerdrCoreRuntimeAdapter[] = [];
afterEach(() => { for (const adapter of adapters.splice(0)) adapter.close(); });

function adapterWith(terminals: unknown[]) {
  const adapter = new HerdrCoreRuntimeAdapter({ socketPath: "/nonexistent/hc.sock", homePath: "/nonexistent", mode: { managed: false } } as never);
  adapters.push(adapter);
  vi.spyOn(adapter as unknown as { call: (method: string) => Promise<unknown> }, "call").mockImplementation(async () => ({ terminals }));
  return adapter;
}

const parent = herdrTabIdToAddress(1);
const child = herdrTabIdToAddress(2);
const terminals = [
  {
    address: parent, state: "live", labels: { ...matrixTabLabels(WS, "tab-1"), "herdr.seen": "4" },
    status: { state: "done", app: "claude-code" }, status_ms: 1_800_000_000_000, turn: 5,
    foreground: { pid: 11, name: "claude", argv: ["claude", "--resume", "secret-session"], cwd: "/home/u/app" },
  },
  {
    address: child, state: "live", labels: matrixTabLabels(WS, "tab-2"), parent,
    foreground: { pid: 12, name: "node", argv: ["node", "/x/node_modules/@openai/codex/bin/codex.js"], cwd: "/home/u/app" },
  },
  { address: herdrTabIdToAddress(3), state: "finished", finished_ms: 1, labels: matrixTabLabels(WS, "tab-3") },
  { address: herdrTabIdToAddress(4), state: "live", labels: { "herdr.tab": "owner-own" } },
];

describe("herdr agent facts", () => {
  it("reads facts for every live Matrix terminal, with parents and no argv", async () => {
    const facts = await adapterWith(terminals).agentFacts([WS]);
    expect([...facts.keys()].sort()).toEqual(["terminal_1", "terminal_2"]);
    const claude = facts.get("terminal_1")!;
    expect(claude.facts).toMatchObject({ report: { state: "done", app: "claude-code", atMs: 1_800_000_000_000 }, turn: 5, seenTurn: 4 });
    expect(claude.facts.foreground).toEqual({ pid: 11, name: "claude", cwd: "/home/u/app", agent: "claude" });
    expect(JSON.stringify([...facts.values()])).not.toContain("secret-session");
    expect(facts.get("terminal_2")).toMatchObject({ parentPaneId: "terminal_1", facts: { report: null, foreground: { agent: "codex" } } });
  });

  it("adds Herdr's screen verdict only with MATRIX_TERMINAL_SCREEN_DETECTION=1, only for agents that never reported", async () => {
    const prompt = " Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel · Tab to amend · ctrl+e to explain";
    const silent = [
      { address: herdrTabIdToAddress(7), state: "live", labels: matrixTabLabels(WS, "tab-7"), reported: false, title: "",
        foreground: { pid: 70, name: "claude", argv: ["claude"], cwd: "/home/u" } },
      { address: herdrTabIdToAddress(8), state: "live", labels: matrixTabLabels(WS, "tab-8"), reported: true, title: "",
        status: { state: "working", app: "claude-code" }, foreground: { pid: 80, name: "claude", argv: ["claude"], cwd: "/home/u" } },
    ];
    const adapter = new HerdrCoreRuntimeAdapter({ socketPath: "/nonexistent/hc.sock", homePath: "/nonexistent", mode: { managed: false } } as never);
    adapters.push(adapter);
    const call = vi.spyOn(adapter as unknown as { call: (method: string, params: Record<string, unknown>) => Promise<unknown> }, "call")
      .mockImplementation(async (method) => (method === "terminal.read" ? { text: prompt } : { terminals: silent }));

    const off = await adapter.agentFacts([WS]);
    expect(off.get("terminal_7")!.facts.screen).toBeUndefined();
    expect(call.mock.calls.some(([method]) => method === "terminal.read")).toBe(false);

    vi.stubEnv("MATRIX_TERMINAL_SCREEN_DETECTION", "1");
    try {
      const on = await adapter.agentFacts([WS]);
      expect(on.get("terminal_7")!.facts.screen).toMatchObject({ agent: "claude", state: "blocked", visibleBlocker: true });
      expect(on.get("terminal_8")!.facts.screen).toBeUndefined();
      expect(call.mock.calls.filter(([method]) => method === "terminal.read").map(([, params]) => params.terminal)).toEqual([herdrTabIdToAddress(7)]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("adds a stopped agent's limit screen only with MATRIX_TERMINAL_SCREEN_DETECTION=1, one screen read per pass", async () => {
    const limited = "  ⎿  You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin) · out of usage credits\n\n╭────╮\n│ > │\n╰────╯";
    const list = [
      // Reported 7501 and stopped: the S4 fallback skips it, the limit watch reads it.
      { address: herdrTabIdToAddress(5), state: "live", labels: matrixTabLabels(WS, "tab-5"), reported: true, title: "",
        status: { state: "idle", app: "claude-code" }, foreground: { pid: 50, name: "claude", argv: ["claude"], cwd: "/home/u" } },
      // Never reported: both detectors want its screen; the core is asked once.
      { address: herdrTabIdToAddress(6), state: "live", labels: matrixTabLabels(WS, "tab-6"), reported: false, title: "",
        foreground: { pid: 60, name: "claude", argv: ["claude"], cwd: "/home/u" } },
    ];
    const adapter = new HerdrCoreRuntimeAdapter({ socketPath: "/nonexistent/hc.sock", homePath: "/nonexistent", mode: { managed: false } } as never);
    adapters.push(adapter);
    const call = vi.spyOn(adapter as unknown as { call: (method: string, params: Record<string, unknown>) => Promise<unknown> }, "call")
      .mockImplementation(async (method) => (method === "terminal.read" ? { text: limited } : { terminals: list }));

    expect((await adapter.agentFacts([WS])).get("terminal_5")!.facts.limit).toBeUndefined();
    vi.stubEnv("MATRIX_TERMINAL_SCREEN_DETECTION", "1");
    // "Dec 15" resolves against the clock: pin it.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 10, 10, 30));
    try {
      const on = await adapter.agentFacts([WS]);
      expect(on.get("terminal_5")!.facts.limit).toMatchObject({
        agent: "claude", window: "week", resetsAt: "2026-12-15T01:00:00.000Z",
        line: "You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin) · out of usage credits",
      });
      expect(on.get("terminal_6")!.facts.limit?.episodeId).toMatch(/^[0-9a-f-]{36}$/);
      const reads = call.mock.calls.filter(([method]) => method === "terminal.read").map(([, params]) => params.terminal);
      expect(reads.sort()).toEqual([herdrTabIdToAddress(5), herdrTabIdToAddress(6)].sort());
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it("reads the limit screen of an agent behind the exit-recorder wrapper, named by its own 7501 report", async () => {
    // agents/run, templates and every command launch run under `/bin/sh -c <recorder> … cmd`,
    // so herdr sees `sh` in front while Claude reports itself as claude-code.
    const limited = "  ⎿  You've hit your 5-hour limit · resets 1:50pm (Europe/Berlin)\n\n╭────╮\n│ > │\n╰────╯";
    const list = [{
      address: herdrTabIdToAddress(9), state: "live", labels: matrixTabLabels(WS, "tab-9"), reported: true, title: "",
      status: { state: "idle", app: "claude-code" }, foreground: { pid: 90, name: "sh", argv: ["/bin/sh", "-c", "…"], cwd: "/home/u" },
    }];
    const adapter = new HerdrCoreRuntimeAdapter({ socketPath: "/nonexistent/hc.sock", homePath: "/nonexistent", mode: { managed: false } } as never);
    adapters.push(adapter);
    vi.spyOn(adapter as unknown as { call: (method: string) => Promise<unknown> }, "call")
      .mockImplementation(async (method) => (method === "terminal.read" ? { text: limited } : { terminals: list }));
    vi.stubEnv("MATRIX_TERMINAL_SCREEN_DETECTION", "1");
    try {
      expect((await adapter.agentFacts([WS])).get("terminal_9")!.facts.limit).toMatchObject({ agent: "claude", window: "5h" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("the status index maps panes to tab refs and the parent to its tab key", async () => {
    const workspaceId = `tws_${"1".repeat(32)}`;
    const store = {
      listRuntimeWorkspaces: async () => [{
        id: workspaceId, zellijSessionName: WS, engine: "herdr",
        tabs: {
          [`tt_${"1".repeat(32)}`]: { status: "running", zellijPaneId: "terminal_1" },
          [`tt_${"2".repeat(32)}`]: { status: "running", zellijPaneId: "terminal_2" },
          [`tt_${"3".repeat(32)}`]: { status: "exited", zellijPaneId: "terminal_3" },
        },
      }],
    };
    const index = createTerminalAgentStatusIndex({ homePath: "/nonexistent", store: store as never, herdr: adapterWith(terminals) });
    const entries = await index.agentFacts();
    expect(entries).toHaveLength(2);
    const child = entries.find((entry) => entry.ref.tabId === `tt_${"2".repeat(32)}`)!;
    expect(child.facts.parentKey).toBe(`${workspaceId}:tt_${"1".repeat(32)}`);
  });
});
