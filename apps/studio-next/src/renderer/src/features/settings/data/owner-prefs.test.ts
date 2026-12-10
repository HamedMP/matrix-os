import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/platform/client", () => ({ currentBearer: async () => "token", useClient: () => null }));
const notices: { tone: string; title: string }[] = [];
vi.mock("@/platform/notifications", () => ({ notify: (input: { tone: string; title: string }) => { notices.push(input); return "id"; } }));

const { keybindingChanges, pullOwnerPref, resetOwnerPrefSync, saveOwnerPref, toChanges, useOwnerPrefSync } = await import("./owner-prefs");
const { useLocalPrefs } = await import("./local-prefs");

interface Call { url: string; method: string; body: unknown }
let calls: Call[] = [];

function serve(handler: (call: Call) => { status: number; body: unknown }) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const call = { url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const { status, body } = handler(call);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  });
}

beforeEach(() => {
  calls = [];
  notices.length = 0;
  resetOwnerPrefSync();
  useLocalPrefs.setState({ cliOpenLinks: true, cliShellIntegration: true, shortcuts: {}, keepAgentsRunning: true, defaultComputer: "primary", mcpAskWrites: true, mcpAutoReadOnly: true, mcpCoordinators: false });
});
afterEach(() => vi.unstubAllGlobals());

describe("owner Studio preferences", () => {
  it("pulls the owner CLI record into this device's settings", async () => {
    serve(() => ({ status: 200, body: { openLinks: false, shellIntegration: true, revision: 4 } }));
    await pullOwnerPref("cli");
    expect(calls[0]!.url).toBe("/api/studio/cli");
    expect(useLocalPrefs.getState().cliOpenLinks).toBe(false);
    expect(useOwnerPrefSync.getState().mode.cli).toBe("owner");
  });

  it("keeps the setting on this device when Main refuses this sign-in (403) or lacks the route (404)", async () => {
    serve(() => ({ status: 403, body: { error: "forbidden" } }));
    await pullOwnerPref("keybindings");
    expect(useOwnerPrefSync.getState().mode.keybindings).toBe("device");
    await saveOwnerPref("keybindings", { shortcuts: { "terminal.new": "mod+alt+t" } });
    expect(useLocalPrefs.getState().shortcuts).toEqual({ "terminal.new": "mod+alt+t" });
    expect(calls.filter((call) => call.method === "PUT")).toHaveLength(0);
  });

  it("sends only the changed fields with the read revision", async () => {
    serve((call) => call.method === "GET"
      ? { status: 200, body: { askWrites: true, autoReadOnly: true, coordinators: false, revision: 7 } }
      : { status: 200, body: { askWrites: true, autoReadOnly: true, coordinators: true, revision: 8 } });
    await pullOwnerPref("mcp-approvals");
    await saveOwnerPref("mcp-approvals", { mcpCoordinators: true });
    expect(calls[1]).toMatchObject({ method: "PUT", body: { baseRevision: 7, changes: { coordinators: true } } });
    expect(useOwnerPrefSync.getState().snapshot["mcp-approvals"]?.revision).toBe(8);
  });

  it("shows the newer value after a 409 instead of keeping the stale edit", async () => {
    let reads = 0;
    serve((call) => {
      if (call.method === "PUT") return { status: 409, body: { error: "revision_conflict" } };
      reads += 1;
      return { status: 200, body: { openLinks: reads === 1, shellIntegration: true, revision: reads } };
    });
    await pullOwnerPref("cli");
    await saveOwnerPref("cli", { cliOpenLinks: true });
    expect(useLocalPrefs.getState().cliOpenLinks).toBe(false);
    expect(notices[0]?.title).toBe("Changed on another device");
  });

  it("puts the old value back when the save fails", async () => {
    serve((call) => call.method === "GET" ? { status: 200, body: { openLinks: true, shellIntegration: true, revision: 1 } } : { status: 500, body: { error: "unavailable" } });
    await pullOwnerPref("cli");
    await saveOwnerPref("cli", { cliShellIntegration: false });
    expect(useLocalPrefs.getState().cliShellIntegration).toBe(true);
    expect(notices[0]?.tone).toBe("error");
  });

  it("keybindings send per-command chords and null for a reset", () => {
    expect(keybindingChanges({ a: "mod+1", b: "mod+2" }, { a: "mod+3", c: "" })).toEqual({ a: "mod+3", c: "", b: null });
  });

  it("computer defaults keep Main's pick unless the person chooses Main, and always send Keep agents running", () => {
    const server = { defaultComputer: "4b5f0c1e-2a3d-4e5f-8a9b-0c1d2e3f4a5b", keepAgentsRunning: true, revision: 2 };
    expect(toChanges("computer-defaults", { keepAgentsRunning: false }, server)).toEqual({ defaultComputer: server.defaultComputer, keepAgentsRunning: false });
    expect(toChanges("computer-defaults", { defaultComputer: "primary" }, server)).toEqual({ defaultComputer: "primary", keepAgentsRunning: true });
    expect(toChanges("computer-defaults", { defaultComputer: "owned-9a7e0001" }, server)).toBeNull();
  });

  it("names a paired computer by its machine uuid from the owned-computer inventory, both ways", async () => {
    const laptop = "9a7e0001-0000-4000-8000-000000000001";
    serve((call) => {
      if (call.url === "/api/auth/owned-computers") return { status: 200, body: { computers: [{ machineId: laptop, runtimeSlot: "owned-9a7e0001", name: "QA Laptop" }], limit: 3 } };
      if (call.method === "GET") return { status: 200, body: { defaultComputer: laptop, keepAgentsRunning: false, revision: 3 } };
      return { status: 200, body: { defaultComputer: "primary", keepAgentsRunning: false, revision: 4 } };
    });
    await pullOwnerPref("computer-defaults");
    expect(useLocalPrefs.getState().defaultComputer).toBe("owned-9a7e0001");
    expect(useLocalPrefs.getState().keepAgentsRunning).toBe(false);
    await saveOwnerPref("computer-defaults", { defaultComputer: "primary" });
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({ defaultComputer: "primary", keepAgentsRunning: false, baseRevision: 3 });
    const machines = new Map([["owned-9a7e0001", laptop]]);
    expect(toChanges("computer-defaults", { defaultComputer: "owned-9a7e0001" }, { defaultComputer: "primary", keepAgentsRunning: true }, machines))
      .toEqual({ defaultComputer: laptop, keepAgentsRunning: true });
    expect(toChanges("computer-defaults", { defaultComputer: "this-mac" }, { defaultComputer: "primary", keepAgentsRunning: true }, machines)).toBeNull();
  });

  it("keeps this device's pick when the inventory can't name Main's saved computer", async () => {
    serve((call) => call.url === "/api/auth/owned-computers"
      ? { status: 503, body: { error: "unavailable" } }
      : { status: 200, body: { defaultComputer: "4b5f0c1e-2a3d-4e5f-8a9b-0c1d2e3f4a5b", keepAgentsRunning: true, revision: 1 } });
    useLocalPrefs.setState({ defaultComputer: "owned-12345678" });
    await pullOwnerPref("computer-defaults");
    expect(useLocalPrefs.getState().defaultComputer).toBe("owned-12345678");
    expect(useOwnerPrefSync.getState().mode["computer-defaults"]).toBe("owner");
  });
});
