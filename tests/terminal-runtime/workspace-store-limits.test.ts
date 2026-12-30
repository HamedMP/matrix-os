// Detects (Codex review of stack #4094, round 2, P0-4): herdr tabs are not
// count-capped, so the store could save a workspace its own readers reject:
// more than the 10,000 tabs a workspace listing allows (every listing then
// failed), or a herdr workspace file over the 16 MiB the reader accepts (every
// read then failed). The store refuses to grow past either limit, and state
// that is already past one can still be listed and shrunk.
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";

const LIMIT_BYTES = 16 * 1024 * 1024;
const homes: string[] = [];
afterEach(async () => { await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true }))); });

const hex = (value: number) => value.toString(16).padStart(32, "0");

/** A herdr workspace whose saved file holds `count` tabs, each a copy of a real one changed by `shape`. */
async function seeded(count: number, shape: (tab: Record<string, unknown>) => void = () => undefined) {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-store-limits-"));
  homes.push(homePath);
  const sidecar = join(homePath, "system", "terminal-workspaces", "herdr-workspaces.json");
  const store = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
  const workspace = await store.ensureWorkspace({});
  const first = await store.createTab(workspace.id, { name: "seed", cwd: "" });
  const saved = JSON.parse(await readFile(sidecar, "utf8"));
  const template = saved.workspaces[workspace.id].tabs[first.id];
  const tabs: Record<string, unknown> = {};
  for (let index = 0; index < count; index += 1) {
    const tab = { ...template, id: `tt_${hex(index)}`, order: index, zellijTabName: `matrix-tab-${hex(index)}` };
    shape(tab);
    tabs[tab.id] = tab;
  }
  saved.workspaces[workspace.id].tabs = tabs;
  await writeFile(sidecar, `${JSON.stringify(saved)}\n`);
  return { store: new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" }), workspaceId: workspace.id, sidecar };
}

const bigCommand = (tab: Record<string, unknown>) => { tab.startupCommand = Array.from({ length: 100 }, () => "x".repeat(4_096)); };

describe("terminal workspace store reader limits", () => {
  it("refuses the tab that would put a workspace past what a listing accepts, and lists it afterwards", async () => {
    const { store, workspaceId, sidecar } = await seeded(10_000);
    const before = await readFile(sidecar, "utf8");
    await expect(store.createTab(workspaceId, { name: "one too many", cwd: "" })).rejects.toMatchObject({ code: "capacity" });
    expect(await readFile(sidecar, "utf8")).toBe(before);
    expect((await store.listWorkspaces())[0]!.tabs).toHaveLength(10_000);

    await store.removeTab({ workspaceId, tabId: `tt_${hex(0)}` });
    await expect(store.createTab(workspaceId, { name: "fits again", cwd: "" })).resolves.toMatchObject({ name: "fits again" });
  }, 60_000);

  it("still lists and shrinks a workspace an earlier build saved past the listing limit", async () => {
    const { store, workspaceId } = await seeded(10_001);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect((await store.listWorkspaces())[0]!.tabs).toHaveLength(10_000);
      await expect(store.createTab(workspaceId, { name: "more", cwd: "" })).rejects.toMatchObject({ code: "capacity" });
      await store.removeTab({ workspaceId, tabId: `tt_${hex(0)}` });
      await store.removeTab({ workspaceId, tabId: `tt_${hex(1)}` });
      await expect(store.createTab(workspaceId, { name: "fits again", cwd: "" })).resolves.toMatchObject({ name: "fits again" });
    } finally { warn.mockRestore(); }
  }, 60_000);

  it("refuses a write that would put the herdr workspace file past what the reader accepts", async () => {
    // 38 tabs of about 410 KiB each: under 16 MiB, and one more such tab is over.
    const { store, workspaceId, sidecar } = await seeded(38, bigCommand);
    expect((await stat(sidecar)).size).toBeLessThan(LIMIT_BYTES);
    for (let more = 0; more < 4; more += 1) {
      await store.createTab(workspaceId, { name: "big", cwd: "", command: Array.from({ length: 100 }, () => "x".repeat(4_096)) })
        .catch((error: unknown) => { expect(error).toMatchObject({ code: "capacity" }); });
    }
    expect((await stat(sidecar)).size).toBeLessThanOrEqual(LIMIT_BYTES);
    await expect(store.createTab(workspaceId, { name: "big", cwd: "", command: Array.from({ length: 100 }, () => "x".repeat(4_096)) }))
      .rejects.toMatchObject({ code: "capacity" });
    // The store still reads, and a small tab still fits.
    await expect(store.createTab(workspaceId, { name: "small", cwd: "" })).resolves.toMatchObject({ name: "small" });
  }, 60_000);

  it("reads and shrinks a herdr workspace file an earlier build saved past the limit", async () => {
    const { store, workspaceId, sidecar } = await seeded(45, bigCommand);
    expect((await stat(sidecar)).size).toBeGreaterThan(LIMIT_BYTES);
    expect((await store.listWorkspaces())[0]!.tabs).toHaveLength(45);
    await expect(store.createTab(workspaceId, { name: "more", cwd: "" })).rejects.toMatchObject({ code: "capacity" });
    for (let index = 0; index < 10; index += 1) await store.removeTab({ workspaceId, tabId: `tt_${hex(index)}` });
    expect((await stat(sidecar)).size).toBeLessThan(LIMIT_BYTES);
    await expect(store.createTab(workspaceId, { name: "fits again", cwd: "" })).resolves.toMatchObject({ name: "fits again" });
  }, 60_000);
});
