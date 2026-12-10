// Outcome: Electron's Studio shows every Matrix computer with its own terminals, read through that
// computer's gateway. Faults detected: counts or tabs from one computer shown on another, ended
// terminals counted as live, a non-monotonic revision (which the store would treat as stale).
import { describe, expect, it, vi } from "vitest";

const tabsBySlot = vi.hoisted(() => new Map<string, Array<{ refKey: string; name: string; group: string; ended: boolean }>>());
vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
vi.mock("@desktop/renderer/src/features/terminal-window/computer-terminals", () => ({
  listComputerTabs: vi.fn(async (api: { slot: string }) => tabsBySlot.get(api.slot) ?? []),
}));
vi.mock("@desktop/renderer/src/lib/api", () => ({
  createApiClient: () => ({ forRuntime: (slot: string) => ({ slot }) }),
}));

import { createStudioComputersStore, computersToTree } from "@matrix-os/ui/studio";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useRuntimeComputers } from "@desktop/renderer/src/stores/runtime-computers";
import { createDesktopComputersSource } from "@desktop/renderer/src/stores/studio/computers";

describe("Electron computers source", () => {
  it("lists each computer with its own terminals and counts", async () => {
    useConnection.setState({ platformHost: "https://app.matrix-os.test" });
    useRuntimeComputers.setState({
      refresh: async () => undefined,
      computers: [
        { handle: "hamed", runtimeSlot: "primary", label: "Main computer", availability: "ready", kind: "customer", gatewayPath: "/vm/hamed", capabilities: [] },
        { handle: "hamed", runtimeSlot: "build", label: "Build computer", availability: "ready", kind: "customer", gatewayPath: "/vm/hamed/build", capabilities: [] },
      ] as never,
    });
    tabsBySlot.set("primary", [{ refKey: "a", name: "fix-ci", group: "matrix-os", ended: false }, { refKey: "b", name: "old", group: "main", ended: true }]);
    tabsBySlot.set("build", [{ refKey: "c", name: "deploy", group: "main", ended: false }]);
    const store = createStudioComputersStore({ source: createDesktopComputersSource() });
    await store.refresh();
    await new Promise((r) => setTimeout(r, 0));
    const tree = computersToTree(store.getState(), Date.now());
    expect(tree.map((c) => c.label)).toEqual(["Main computer", "Build computer"]);
    expect(tree[0]!.projects.flatMap((p) => p.sessions.map((s) => s.title))).toEqual(["fix-ci", "old"]);
    expect(tree[1]!.projects.flatMap((p) => p.sessions.map((s) => s.title))).toEqual(["deploy"]);
    expect(store.getState().computers["computer:primary"]!.summary!.terminals.total).toBe(1);
    const first = store.getState().computers["computer:build"]!.summary!.revision;
    await store.refreshComputer("computer:build");
    await new Promise((r) => setTimeout(r, 0));
    expect(store.getState().computers["computer:build"]!.summary!.revision).toBeGreaterThan(first);
    store.dispose();
  });
});
