import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEngineRoutingAdapter } from "../../packages/terminal-runtime/src/engine-routing-adapter.js";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";
import type { ZellijRuntimeAdapter } from "../../packages/terminal-runtime/src/runtime.js";

const ZELLIJ_SESSION = `matrix-w-${"0".repeat(32)}`;
const HERDR_SESSION = `matrix-h-${"0".repeat(32)}`;

function fakeEngine(): ZellijRuntimeAdapter & { createTab: ReturnType<typeof vi.fn> } {
  return {
    ensureSession: vi.fn(async () => undefined),
    createTab: vi.fn(async () => ({ tabId: 1, paneId: "terminal_1" })),
    openAttachment: vi.fn(),
    subscribeWorkspace: vi.fn(),
  } as never;
}

describe("engine routing adapter", () => {
  it("routes each call by the workspace engine", async () => {
    const zellij = fakeEngine();
    const herdr = fakeEngine();
    const router = createEngineRoutingAdapter({ zellij, herdr });
    await router.createTab(ZELLIJ_SESSION, { internalName: "x", cwd: "" });
    await router.createTab(HERDR_SESSION, { internalName: "y", cwd: "" });
    expect(zellij.createTab).toHaveBeenCalledWith(ZELLIJ_SESSION, { internalName: "x", cwd: "" }, undefined);
    expect(herdr.createTab).toHaveBeenCalledWith(HERDR_SESSION, { internalName: "y", cwd: "" }, undefined);
    expect(zellij.createTab).toHaveBeenCalledTimes(1);
  });

  it("sends an adopted workspace's calls to the adapter on its own Herdr core (import phase 3b)", async () => {
    const herdr = fakeEngine();
    const owners = fakeEngine();
    const ADOPTED = `matrix-h-${"a".repeat(32)}`;
    const router = createEngineRoutingAdapter({ herdr, herdrFor: (session) => (session === ADOPTED ? owners : undefined) });
    await router.createTab(ADOPTED, { internalName: "a", cwd: "" });
    await router.createTab(HERDR_SESSION, { internalName: "m", cwd: "" });
    expect(owners.createTab).toHaveBeenCalledWith(ADOPTED, { internalName: "a", cwd: "" }, undefined);
    expect(herdr.createTab).toHaveBeenCalledWith(HERDR_SESSION, { internalName: "m", cwd: "" }, undefined);
    expect(owners.createTab).toHaveBeenCalledTimes(1);
    expect(herdr.createTab).toHaveBeenCalledTimes(1);
  });

  it("refuses a herdr workspace when no herdr engine is installed, and reports defaults for engines without the optional call", async () => {
    const router = createEngineRoutingAdapter({ zellij: fakeEngine() });
    await expect(router.createTab(HERDR_SESSION, { internalName: "y", cwd: "" })).rejects.toMatchObject({ code: "unavailable" });
    const herdrOnly = createEngineRoutingAdapter({ herdr: fakeEngine() });
    await expect(herdrOnly.listHeldPaneExits!(HERDR_SESSION)).resolves.toEqual([]);
    await expect(herdrOnly.getCommandState!(HERDR_SESSION, 1, "terminal_1")).resolves.toBe("unknown");
    await expect(herdrOnly.paneAction!(HERDR_SESSION, 1, "terminal_1", { type: "split", direction: "right" } as never))
      .rejects.toMatchObject({ code: "unavailable" });
  });
});

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function home() {
  const root = await mkdtemp(join(tmpdir(), "mws-"));
  roots.push(root);
  await mkdir(join(root, "system"), { recursive: true });
  return root;
}

describe("workspace store engine", () => {
  it("new workspaces take the flag's engine; existing ones keep theirs", async () => {
    const homePath = await home();
    const zellijStore = new TerminalWorkspaceStore({ homePath });
    const main = await zellijStore.ensureWorkspace();
    const herdrStore = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
    const project = await herdrStore.ensureWorkspace({ projectId: "proj_one" });
    const runtime = await herdrStore.listRuntimeWorkspaces();
    const byId = Object.fromEntries(runtime.map((workspace) => [workspace.id, workspace]));
    expect(byId[main.id]).toMatchObject({ zellijSessionName: expect.stringMatching(/^matrix-w-/) });
    expect(byId[main.id]!.engine).toBeUndefined();
    expect(byId[project.id]).toMatchObject({ engine: "herdr", zellijSessionName: expect.stringMatching(/^matrix-h-/) });
    // The existing main workspace stays where it is.
    await expect(herdrStore.ensureWorkspace()).resolves.toMatchObject({ id: main.id });
  });

  it("loads pre-2772 state as engine zellij", async () => {
    const homePath = await home();
    const store = new TerminalWorkspaceStore({ homePath });
    await store.ensureWorkspace();
    const statePath = join(homePath, "system", "terminal-workspaces.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    for (const workspace of Object.values(state.workspaces) as Array<Record<string, unknown>>) delete workspace.engine;
    await writeFile(statePath, JSON.stringify(state));
    const reloaded = await new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" }).listRuntimeWorkspaces();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]!.zellijSessionName).toMatch(/^matrix-w-/);
  });
});
