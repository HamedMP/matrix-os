// Detects (D58): a herdr status without a core time getting a fresh `Date.now()`
// on every poll, so a wait after a newer send sees the old `done` as a new
// report and stops early. Untimed facts keep an unknown time on every read.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTerminalAgentStatusIndex } from "../../packages/terminal-runtime/src/agent-status.js";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { herdrTabIdToAddress, matrixTabLabels } from "../../packages/terminal-runtime/src/herdr-labels.js";
import { reportPredatesSend } from "../../packages/gateway/src/terminal-agent/status-source.js";

const WS = `matrix-h-${"a".repeat(32)}`;
const workspaceId = `tws_${"1".repeat(32)}`;
const tabId = `tt_${"1".repeat(32)}`;
const adapters: HerdrCoreRuntimeAdapter[] = [];
afterEach(() => { for (const adapter of adapters.splice(0)) adapter.close(); vi.useRealTimers(); vi.unstubAllEnvs(); });

function indexWith(terminal: Record<string, unknown>) {
  const adapter = new HerdrCoreRuntimeAdapter({ socketPath: "/nonexistent/hc.sock", homePath: "/nonexistent", mode: { managed: false } } as never);
  adapters.push(adapter);
  vi.spyOn(adapter as unknown as { call: () => Promise<unknown> }, "call").mockImplementation(async () => ({
    terminals: [{ address: herdrTabIdToAddress(1), state: "live", labels: matrixTabLabels(WS, "tab-1"), ...terminal }],
  }));
  const store = { listRuntimeWorkspaces: async () => [{ id: workspaceId, zellijSessionName: WS, tabs: { [tabId]: { status: "running", zellijPaneId: "terminal_1" } } }] };
  return createTerminalAgentStatusIndex({ homePath: "/nonexistent", store: store as never, herdr: adapter });
}

describe("untimed herdr status", () => {
  it("keeps the same fact without a time across polls, so it never postdates a send", async () => {
    vi.stubEnv("MATRIX_TERMINAL_UNTIMED_STATUS", "1");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    const index = indexWith({ status: { state: "done" }, status_ms: null });
    const first = await index.list();
    const sentAt = Date.now();
    vi.setSystemTime(2_000_000);
    const second = await index.list();
    expect(first).toEqual(second);
    expect(second[0]).toMatchObject({ status: "done" });
    expect(second[0]!.reportedAt).toBeUndefined();
    expect(reportPredatesSend(second[0]!, sentAt)).toBe(true);
  });

  it("keeps the previous read-time fallback while the switch is off", async () => {
    vi.stubEnv("MATRIX_TERMINAL_UNTIMED_STATUS", "");
    const index = indexWith({ status: { state: "done" }, status_ms: null });
    const [entry] = await index.list();
    expect(entry!.reportedAt).toEqual(expect.any(String));
  });

  it("keeps the core's own time when it gives one", async () => {
    const index = indexWith({ status: { state: "done" }, status_ms: 1_800_000_000_000 });
    const [entry] = await index.list();
    expect(entry!.reportedAt).toBe(new Date(1_800_000_000_000).toISOString());
    expect(reportPredatesSend(entry!, 1_800_000_000_001)).toBe(true);
    expect(reportPredatesSend(entry!, 1_799_999_999_999)).toBe(false);
  });
});
