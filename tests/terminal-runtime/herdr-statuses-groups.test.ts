// Detects: herdr agent statuses freezing once the owner has more than 2,048 Matrix
// terminals across all workspaces (spec 2772 E3/E4: tabs are uncapped). statuses()
// reads one bounded list per workspace, so the total never trips the list bound.
import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalRuntimeError } from "../../packages/terminal-runtime/src/errors.js";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { HERDR_LABEL, herdrTabIdToAddress, matrixTabLabels } from "../../packages/terminal-runtime/src/herdr-labels.js";

const WS_A = `matrix-h-${"a".repeat(32)}`;
const WS_B = `matrix-h-${"b".repeat(32)}`;
const WS_HUGE = `matrix-h-${"c".repeat(32)}`;

function terminalsFor(sessionName: string, from: number, count: number) {
  return Array.from({ length: count }, (_, index) => ({
    address: herdrTabIdToAddress(from + index),
    state: "live",
    labels: matrixTabLabels(sessionName, `tab-${from + index}`),
    status: { state: "working", msg: null },
    status_ms: 1_800_000_000_000,
  }));
}

const adapters: HerdrCoreRuntimeAdapter[] = [];
afterEach(() => { for (const adapter of adapters.splice(0)) adapter.close(); });

function adapterWith(byWorkspace: Record<string, unknown[] | Error>) {
  const adapter = new HerdrCoreRuntimeAdapter({
    socketPath: "/nonexistent/hc.sock", homePath: "/nonexistent",
    mode: { managed: false },
  } as never);
  adapters.push(adapter);
  const call = vi.spyOn(adapter as unknown as { call: (method: string, params: Record<string, unknown>) => Promise<unknown> }, "call")
    .mockImplementation(async (method, params) => {
      expect(method).toBe("terminal.list");
      const labels = params.labels as Record<string, string>;
      const workspace = labels[HERDR_LABEL.workspace];
      if (!workspace) return { terminals: Object.values(byWorkspace).flatMap((value) => (Array.isArray(value) ? value : [])) };
      const value = byWorkspace[workspace] ?? [];
      if (value instanceof Error) throw value;
      return { terminals: value };
    });
  return { adapter, call };
}

describe("herdr statuses in bounded groups", () => {
  it("reads more than 2,048 terminals across workspaces, one list per workspace", async () => {
    const { adapter, call } = adapterWith({ [WS_A]: terminalsFor(WS_A, 0, 1_500), [WS_B]: terminalsFor(WS_B, 1_500, 1_500) });
    const facts = await adapter.statuses([WS_A, WS_B]);
    expect(facts.size).toBe(3_000);
    expect(facts.get("terminal_2999")).toMatchObject({ status: "working" });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("keeps the other workspaces' facts when one workspace alone is over the bound", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const { adapter } = adapterWith({ [WS_A]: terminalsFor(WS_A, 0, 10), [WS_HUGE]: terminalsFor(WS_HUGE, 10, 2_049) });
      const facts = await adapter.statuses([WS_A, WS_HUGE]);
      expect(facts.size).toBe(10);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("still fails the read when the core is unavailable, so the index keeps its last facts", async () => {
    const { adapter } = adapterWith({ [WS_A]: terminalsFor(WS_A, 0, 10), [WS_B]: new TerminalRuntimeError("unavailable") });
    await expect(adapter.statuses([WS_A, WS_B])).rejects.toMatchObject({ code: "unavailable" });
  });

  it("makes no call when there are no herdr workspaces", async () => {
    const { adapter, call } = adapterWith({});
    await expect(adapter.statuses([])).resolves.toEqual(new Map());
    expect(call).not.toHaveBeenCalled();
  });
});
