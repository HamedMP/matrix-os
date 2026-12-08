// Listings and persisted workspace files have separate reader budgets.
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
  it.each([10_000, 10_001])("creates terminals with %i saved tabs and returns a bounded listing", async (count) => {
    const { store, workspaceId } = await seeded(count);
    const created = await store.createTab(workspaceId, { name: "new terminal", cwd: "" });
    const listing = (await store.listWorkspaces())[0]!.tabs;
    expect(listing).toHaveLength(10_000);
    expect(listing.at(-1)?.id).toBe(created.id);
    // A tab outside the recent listing remains addressable, including for removal.
    const oldest = { workspaceId, tabId: `tt_${hex(0)}` };
    expect(await store.getTab(oldest)).toMatchObject({ name: "seed" });
    await store.removeTab(oldest);
    expect(await store.getTab(oldest)).toBeUndefined();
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
