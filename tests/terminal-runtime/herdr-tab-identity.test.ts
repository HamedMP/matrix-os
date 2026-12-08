// Detects (Codex review of stack #4094, round 2):
// P0-3: a saved address that now names another tab of the same workspace was
//   ended by Close and Delete, and typed into through a cached stream.
// P1-1: Delete forgot the tab although `terminal.rm` failed and the finished
//   terminal, with its output, was still in the core.
// P1-3: a program that exited while nobody observed it lost its exit code.
import { afterEach, describe, expect, it, vi } from "vitest";
import { HcCallError } from "@matrix-os/herdr-core-client/client";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { HERDR_LABEL, herdrTabIdToAddress, matrixTabLabels } from "../../packages/terminal-runtime/src/herdr-labels.js";

const WS = `matrix-h-${"a".repeat(32)}`;
type FakeTerminal = { address: string; state: string; exit_code?: number | null; labels: Record<string, string> };

const terminal = (tabId: number, tab: string, extra: Partial<FakeTerminal> = {}): FakeTerminal => (
  { address: herdrTabIdToAddress(tabId), state: "live", labels: matrixTabLabels(WS, tab), ...extra });

const adapters: HerdrCoreRuntimeAdapter[] = [];
afterEach(() => { for (const adapter of adapters.splice(0)) adapter.close(); });

/** A core holding `list`. `refuse` names methods the core answers with an error. */
function adapterOver(list: FakeTerminal[], refuse: string[] = []) {
  const adapter = new HerdrCoreRuntimeAdapter({ socketPath: "/nonexistent/hc.sock", homePath: "/nonexistent", mode: { managed: false } } as never);
  adapters.push(adapter);
  const calls: string[] = [];
  vi.spyOn(adapter as unknown as { call: (method: string, params: Record<string, unknown>) => Promise<unknown> }, "call")
    .mockImplementation(async (method, params) => {
      if (method === "terminal.list") {
        const wanted = params.labels as Record<string, string>;
        return { terminals: list.filter((entry) => (params.all || entry.state === "live")
          && Object.entries(wanted).every(([key, value]) => entry.labels[key] === value)) };
      }
      const index = list.findIndex((entry) => entry.address === params.terminal);
      if (index < 0) throw new HcCallError("not_found");
      if (method === "terminal.get") return list[index];
      calls.push(`${method} ${String(params.terminal)}`);
      if (refuse.includes(method)) throw new HcCallError("busy");
      if (method === "terminal.kill") list[index]!.state = "finished";
      if (method === "terminal.rm") list.splice(index, 1);
      return {};
    });
  return { adapter, calls };
}

describe("herdr close and delete need the tab's own terminal (P0-3)", () => {
  it("never ends another tab of the same workspace that now holds the saved address", async () => {
    const list = [terminal(1, "tab-b")];
    const { adapter, calls } = adapterOver(list);
    await adapter.closeTab(WS, 1, "tab-a");
    await adapter.paneAction(WS, 1, "terminal_1", { type: "close" }, "tab-a");
    expect(calls).toEqual([]);
    expect(list[0]!.state).toBe("live");
  });

  it("refuses to end a terminal when the caller does not say which tab it means", async () => {
    const { adapter, calls } = adapterOver([terminal(1, "tab-a")]);
    await expect(adapter.closeTab(WS, 1)).rejects.toMatchObject({ code: "failed" });
    expect(calls).toEqual([]);
  });

  it("ends the tab's own terminal", async () => {
    const list = [terminal(1, "tab-a"), terminal(2, "tab-b")];
    const { adapter } = adapterOver(list);
    await adapter.closeTab(WS, 1, "tab-a");
    expect(list.map((entry) => entry.labels[HERDR_LABEL.tab])).toEqual(["tab-b"]);
  });

  it("drops a cached stream once the core connection it was verified on is gone", async () => {
    const list = [terminal(1, "tab-a")];
    const { adapter } = adapterOver(list);
    const written: string[] = [];
    const stream = { write: (data: Buffer) => { written.push(data.toString()); }, resize: () => undefined, close: () => undefined };
    const inner = adapter as unknown as { current: object | null; leaseStream: () => Promise<unknown> };
    vi.spyOn(inner, "leaseStream").mockImplementation(async () => ({ connection: { attach: async () => stream }, release: () => undefined }));
    inner.current = { core: "first", close: () => undefined };
    let exits = 0;
    await adapter.openAttachment(WS, {
      paneId: "terminal_1", internalName: "tab-a", size: { cols: 80, rows: 24 }, onData: () => undefined, onExit: () => { exits += 1; },
    });
    await adapter.writeToPane(WS, "terminal_1", Buffer.from("same core"), "tab-a");
    expect(written).toEqual(["same core"]);

    // The core restarted; the address now names another tab.
    inner.current = { core: "second", close: () => undefined };
    list[0] = terminal(1, "tab-b");
    await expect(adapter.writeToPane(WS, "terminal_1", Buffer.from("rm -rf"), "tab-a")).rejects.toMatchObject({ code: "not_found" });
    expect(written).toEqual(["same core"]);
    expect(exits).toBe(1);
  });
});

describe("herdr delete and close confirm the outcome (P1-1)", () => {
  it("delete fails while the finished terminal is still in the core, so the record is kept for a retry", async () => {
    const list = [terminal(1, "tab-a")];
    const { adapter, calls } = adapterOver(list, ["terminal.rm"]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await expect(adapter.closeTab(WS, 1, "tab-a")).rejects.toMatchObject({ code: "failed" });
    } finally { warn.mockRestore(); }
    expect(calls).toEqual(["terminal.kill t1", "terminal.rm t1"]);
    expect(list).toHaveLength(1);
  });

  it("close succeeds once the program is finished and keeps its output", async () => {
    const list = [terminal(1, "tab-a")];
    const { adapter } = adapterOver(list);
    await adapter.paneAction(WS, 1, "terminal_1", { type: "close" }, "tab-a");
    expect(list).toEqual([expect.objectContaining({ state: "finished" })]);
  });

  it("close fails while the program is still running", async () => {
    const { adapter } = adapterOver([terminal(1, "tab-a")], ["terminal.kill"]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await expect(adapter.paneAction(WS, 1, "terminal_1", { type: "close" }, "tab-a")).rejects.toMatchObject({ code: "failed" });
    } finally { warn.mockRestore(); }
  });
});

describe("herdr exit of a tab nobody observed (P1-3)", () => {
  it("reads the finished terminal's exit code by the tab's labels", async () => {
    const { adapter } = adapterOver([terminal(1, "tab-a", { state: "finished", exit_code: 3 }), terminal(2, "tab-b")]);
    await expect(adapter.endedTabExit(WS, "tab-a")).resolves.toEqual({ exitCode: 3 });
    // Still running, and no terminal at all: neither is an exit record.
    await expect(adapter.endedTabExit(WS, "tab-b")).resolves.toBeUndefined();
    await expect(adapter.endedTabExit(WS, "tab-c")).resolves.toBeUndefined();
  });
});
