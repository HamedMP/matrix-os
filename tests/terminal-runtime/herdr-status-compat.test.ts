// Detects: a runtime emitting status fields that a gateway on the built (dist)
// runtime package rejects with its strict schema, which drops every agent status.
// New fields stay behind the switch of the code that consumes them.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTerminalAgentStatusIndex } from "../../packages/terminal-runtime/src/agent-status.js";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { herdrTabIdToAddress, matrixTabLabels } from "../../packages/terminal-runtime/src/herdr-labels.js";

const WS = `matrix-h-${"a".repeat(32)}`;
const workspaceId = `tws_${"1".repeat(32)}`;
const tabId = `tt_${"1".repeat(32)}`;
const adapters: HerdrCoreRuntimeAdapter[] = [];
afterEach(() => { for (const adapter of adapters.splice(0)) adapter.close(); vi.unstubAllEnvs(); });

async function entries() {
  const adapter = new HerdrCoreRuntimeAdapter({ socketPath: "/nonexistent/hc.sock", homePath: "/nonexistent", mode: { managed: false } } as never);
  adapters.push(adapter);
  vi.spyOn(adapter as unknown as { call: () => Promise<unknown> }, "call").mockImplementation(async () => ({
    terminals: [{ address: herdrTabIdToAddress(1), state: "live", labels: matrixTabLabels(WS, "tab-1"), status: { state: "done" }, status_ms: 1_800_000_000_000, turn: 3 }],
  }));
  const store = { listRuntimeWorkspaces: async () => [{ id: workspaceId, zellijSessionName: WS, tabs: { [tabId]: { status: "running", zellijPaneId: "terminal_1" } } }] };
  return createTerminalAgentStatusIndex({ homePath: "/nonexistent", store: store as never, herdr: adapter }).list();
}

describe("status entries stay readable by older gateways", () => {
  it("has exactly the fields of the 14:09 schema while the untimed switch is off", async () => {
    const [entry] = await entries();
    expect(Object.keys(entry!).sort()).toEqual(["ref", "reportedAt", "source", "status"]);
  });

  it("adds turn only with MATRIX_TERMINAL_UNTIMED_STATUS=1", async () => {
    vi.stubEnv("MATRIX_TERMINAL_UNTIMED_STATUS", "1");
    const [entry] = await entries();
    expect(entry!.turn).toBe(3);
  });
});
