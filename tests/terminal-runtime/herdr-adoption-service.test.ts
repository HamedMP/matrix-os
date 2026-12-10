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
  tab: null, cwd: "projects/matrix-os", createdAtMs: 1, adopted, facts: { observedAtMs: 1 },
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
