// Detects (Herdr import phase 3c): an adopt that leaves labels without tab records (or tab
// records without labels), a second adopt duplicating tabs, adopted workspaces not routed to
// their own core after a restart, and un-adopt ending the program.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HerdrImportTerminal } from "@matrix-os/contracts/terminal-agent-status";
import { createHerdrAdoptionService } from "../../packages/terminal-runtime/src/herdr-adoption-service.js";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";

const SPACE = "spe474ff3ac540877c875fedcb7c2b6d4a";
const OTHER = "spaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const terminal = (address: string, space = SPACE, adopted = false): HerdrImportTerminal => ({
  address, name: null, title: `title ${address}`, space: { id: space, name: space === SPACE ? "matrix-os" : "atv" },
  tab: { id: "tbad4120267f5e028657acd9119406b8f4", name: "retire fast-ci" }, cwd: "projects/matrix-os", createdAtMs: 1, adopted, facts: { observedAtMs: 1 },
});
const homes: string[] = [];
afterEach(async () => { for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true }); });

async function harness(terminals: HerdrImportTerminal[]) {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-herdr-adoption-service-"));
  homes.push(homePath);
  const store = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
  const call = vi.fn(async () => ({}));
  const adapters: string[] = [];
  const service = createHerdrAdoptionService({
    store,
    list: async (session) => (session === "default" ? terminals : []),
    call: () => call,
    makeAdapter: (session) => { adapters.push(session); return { session } as never; },
  });
  return { homePath, store, service, call, adapters };
}

describe("Herdr adoption service", () => {
  it("adopts a space minus the checklist as one herdr workspace with running tabs, labelled in place", async () => {
    const h = await harness([terminal("t1"), terminal("t2"), terminal("t3"), terminal("t9", OTHER)]);
    const result = await h.service.adopt({ session: "default", spaceId: SPACE, exclude: ["t3"] });
    expect(result.workspace).toMatchObject({ scope: "herdr", herdrSession: "default", herdrSpace: { id: SPACE, name: "matrix-os" } });
    expect(result.tabs.map((tab) => tab.name)).toEqual(["title t1", "title t2"]);
    // Herdr's own tab grouping comes along, for grouping inside the space.
    expect(result.tabs[0]!.herdrTab).toEqual({ id: "tbad4120267f5e028657acd9119406b8f4", name: "retire fast-ci" });
    expect(result.skipped).toEqual([{ address: "t3", reason: "excluded" }]);
    expect(h.call.mock.calls.map(([, params]) => (params as { terminal: string }).terminal)).toEqual(["t1", "t2"]);
    // Routed to the owner's own core.
    const runtime = await h.store.getRuntimeWorkspace(result.workspace.id);
    expect(h.service.herdrFor(runtime!.zellijSessionName)).toEqual({ session: "default" });
  });

  it("is idempotent: a second adopt of the same space adds nothing", async () => {
    const terminals = [terminal("t1")];
    const h = await harness(terminals);
    const first = await h.service.adopt({ session: "default", spaceId: SPACE, exclude: [] });
    terminals[0] = terminal("t1", SPACE, true);
    const second = await h.service.adopt({ session: "default", spaceId: SPACE, exclude: [] });
    expect(second.workspace.id).toBe(first.workspace.id);
    expect(second.tabs).toEqual([]);
    expect(second.skipped).toEqual([{ address: "t1", reason: "adopted" }]);
  });

  it("refuses Matrix's own sessions and unknown spaces", async () => {
    const h = await harness([terminal("t1")]);
    await expect(h.service.adopt({ session: "matrix-dev", spaceId: SPACE, exclude: [] })).rejects.toThrow();
    await expect(h.service.adopt({ session: "default", spaceId: OTHER, exclude: [] })).rejects.toThrow();
    expect(h.call).not.toHaveBeenCalled();
  });

  it("routes adopted workspaces again after a restart, and un-adopt only removes labels and records", async () => {
    const h = await harness([terminal("t1"), terminal("t2")]);
    const { workspace, tabs } = await h.service.adopt({ session: "default", spaceId: SPACE, exclude: [] });
    const restarted = createHerdrAdoptionService({
      store: new TerminalWorkspaceStore({ homePath: h.homePath, newWorkspaceEngine: "herdr" }),
      list: async () => [], call: () => h.call, makeAdapter: (session) => ({ session }) as never,
    });
    await restarted.restore();
    const runtime = await h.store.getRuntimeWorkspace(workspace.id);
    expect(restarted.herdrFor(runtime!.zellijSessionName)).toEqual({ session: "default" });
    h.call.mockClear();
    const released = await restarted.unadopt({ workspaceId: workspace.id, tabIds: [tabs[0]!.id] });
    expect(released).toEqual({ released: [tabs[0]!.id], failed: [] });
    expect(h.call.mock.calls.every(([method]) => method === "terminal.label")).toBe(true);
    expect((await h.store.listWorkspaces()).find((entry) => entry.id === workspace.id)!.tabs.map((tab) => tab.id)).toEqual([tabs[1]!.id]);
  });
});

describe("status of adopted terminals", () => {
  it("reads each core separately, so the same pane id on two cores never mixes up facts", async () => {
    const { createTerminalAgentStatusIndex } = await import("../../packages/terminal-runtime/src/agent-status.js");
    const h = await harness([terminal("t5")]);
    const main = await h.store.ensureWorkspace();
    const local = await h.store.createTab(main.id, { name: "local", cwd: "" });
    await h.store.activateTab({ workspaceId: main.id, tabId: local.id }, { tabId: 5, paneId: "terminal_5" } as never);
    const { workspace, tabs } = await h.service.adopt({ session: "default", spaceId: SPACE, exclude: [] });
    const runtimeAdopted = await h.store.getRuntimeWorkspace(workspace.id);
    const facts = (state: string) => ({
      statuses: async () => new Map([["terminal_5", { status: state, reportedAt: null }]]),
      agentFacts: async () => new Map([["terminal_5", { facts: { observedAtMs: 1, report: { state, app: "claude-code", atMs: null } } }]]),
    });
    const runtimeCore = facts("working");
    const ownerCore = facts("blocked");
    const index = createTerminalAgentStatusIndex({
      homePath: h.homePath, store: h.store, herdr: runtimeCore as never,
      herdrFor: (session) => (session === runtimeAdopted!.zellijSessionName ? ownerCore as never : undefined),
    });
    const byTab = Object.fromEntries((await index.agentFacts()).map((entry) => [entry.ref.tabId, entry.facts.report?.state]));
    expect(byTab).toEqual({ [local.id]: "working", [tabs[0]!.id]: "blocked" });
    const words = Object.fromEntries((await index.list()).map((entry) => [entry.ref.tabId, entry.status]));
    expect(words).toEqual({ [local.id]: "working", [tabs[0]!.id]: "blocked" });
  });
});

describe("Adopt/UnadoptHerdrTerminals over the runtime socket", () => {
  it("adopts and un-adopts when wired, and answers null when the import is off", async () => {
    const { TerminalRuntimeSocketServer } = await import("../../packages/terminal-runtime/src/socket-server.js");
    const { TerminalRuntimeSocketClient } = await import("../../packages/terminal-runtime/src/socket-client.js");
    const h = await harness([terminal("t1")]);
    const on = new TerminalRuntimeSocketServer({ socketPath: join(h.homePath, "on.sock"), runtime: {} as never, herdrAdoption: h.service });
    const off = new TerminalRuntimeSocketServer({ socketPath: join(h.homePath, "off.sock"), runtime: {} as never });
    await on.start();
    await off.start();
    try {
      const client = new TerminalRuntimeSocketClient({ socketPath: join(h.homePath, "on.sock") });
      const adopted = await client.adoptHerdrTerminals({ session: "default", spaceId: SPACE, exclude: [] });
      expect(adopted).toMatchObject({ workspace: { scope: "herdr" }, tabs: [{ name: "title t1", status: "running" }], skipped: [] });
      expect(await client.unadoptHerdrTerminals({ workspaceId: adopted!.workspace.id })).toEqual({ released: [adopted!.tabs[0]!.id], failed: [] });
      const disabled = new TerminalRuntimeSocketClient({ socketPath: join(h.homePath, "off.sock") });
      expect(await disabled.adoptHerdrTerminals({ session: "default", spaceId: SPACE, exclude: [] })).toBeNull();
      await expect(client.adoptHerdrTerminals({ session: "../x", spaceId: SPACE, exclude: [] })).rejects.toThrow();
    } finally {
      await on.close();
      await off.close();
    }
  });
});

describe("adopt and un-adopt are serialized per session", () => {
  it("two adopts racing on the same space create each canonical tab once, even from a stale list", async () => {
    const h = await harness([terminal("t1"), terminal("t2")]);
    const [first, second] = await Promise.all([
      h.service.adopt({ session: "default", spaceId: SPACE, exclude: [] }),
      h.service.adopt({ session: "default", spaceId: SPACE, exclude: [] }),
    ]);
    expect(second.workspace.id).toBe(first.workspace.id);
    const listed = (await h.store.listWorkspaces()).find((workspace) => workspace.id === first.workspace.id)!;
    expect(listed.tabs.map((tab) => tab.name).sort()).toEqual(["title t1", "title t2"]);
    // The core was labelled once per terminal.
    expect(h.call.mock.calls.map(([, params]) => (params as { terminal: string }).terminal).sort()).toEqual(["t1", "t2"]);
  });
});

describe("adoption allow-list", () => {
  it("refuses to adopt from a session outside MATRIX_HERDR_IMPORT_SESSIONS", async () => {
    const h = await harness([terminal("t1")]);
    const limited = createHerdrAdoptionService({
      store: h.store, list: async () => [terminal("t1")], call: () => h.call,
      makeAdapter: (session) => ({ session }) as never, allowSession: (session) => session === "qa-import",
    });
    await expect(limited.adopt({ session: "default", spaceId: SPACE, exclude: [] })).rejects.toThrow();
    expect(h.call).not.toHaveBeenCalled();
  });
});

describe("un-adopting the last tab", () => {
  it("removes the emptied adopted workspace too, and keeps one that still has tabs", async () => {
    const h = await harness([terminal("t1"), terminal("t2")]);
    const { workspace, tabs } = await h.service.adopt({ session: "default", spaceId: SPACE, exclude: [] });
    await h.service.unadopt({ workspaceId: workspace.id, tabIds: [tabs[0]!.id] });
    expect((await h.store.listWorkspaces()).some((entry) => entry.id === workspace.id)).toBe(true);
    await h.service.unadopt({ workspaceId: workspace.id, tabIds: [tabs[1]!.id] });
    expect((await h.store.listWorkspaces()).some((entry) => entry.id === workspace.id)).toBe(false);
  });
});

describe("un-adopt cleanup race", () => {
  it("keeps the adopted workspace and its routing when a tab is staged into it while the last tab is released", async () => {
    const h = await harness([terminal("t1")]);
    const { workspace, tabs } = await h.service.adopt({ session: "default", spaceId: SPACE, exclude: [] });
    const runtime = await h.store.getRuntimeWorkspace(workspace.id);
    // An ordinary createTab lands right after the last adopted tab's record goes.
    const removeTab = h.store.removeTab.bind(h.store);
    let staging: Promise<{ id: string }> | null = null;
    h.store.removeTab = async (ref) => {
      await removeTab(ref);
      // Started, not awaited: it commits between any emptiness read and the removal.
      staging = h.store.createTab(workspace.id, { name: "staged", cwd: "" });
    };
    await h.service.unadopt({ workspaceId: workspace.id, tabIds: [tabs[0]!.id] });
    const staged = (await staging!).id;
    const listed = (await h.store.listWorkspaces()).find((entry) => entry.id === workspace.id);
    expect(listed?.tabs.map((tab) => tab.id)).toEqual([staged]);
    expect(h.service.herdrFor(runtime!.zellijSessionName)).toEqual({ session: "default" });
  });
});
