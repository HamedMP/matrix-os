import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TerminalDirectoryEntry } from "@matrix-os/contracts/terminal-search";
import { SEARCH_LINES_PER_TERMINAL, TerminalSearchIndex } from "../../packages/terminal-runtime/src/search-index.js";
import { createTerminalSearch } from "../../packages/terminal-runtime/src/terminal-search.js";
import { createTerminalDirectory } from "../../packages/terminal-runtime/src/terminal-directory.js";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";

function entry(n: number, overrides: Partial<TerminalDirectoryEntry> = {}): TerminalDirectoryEntry {
  return {
    ref: { workspaceId: `tws_${"0".repeat(32)}`, tabId: `tt_${String(n).padStart(32, "0")}` },
    name: `tab ${n}`, space: "main", number: n, localAddress: `main/${n}`, status: "running",
    statusAt: "2026-12-08T01:00:00.000Z", cwd: "", updatedAt: `2026-12-08T01:00:${String(n % 60).padStart(2, "0")}.000Z`,
    ...overrides,
  };
}

describe("terminal search index", () => {
  it("literal match only; regex metacharacters are not interpreted", async () => {
    const index = new TerminalSearchIndex({ capture: async () => ["error: a.b failed", "aXb", "(.*)+ boom", "fine"] });
    await index.refresh([entry(1)]);
    expect(index.search("a.b", [entry(1)]).map((hit) => hit.line)).toEqual(["error: a.b failed"]);
    expect(index.search("(.*)+", [entry(1)]).map((hit) => hit.line)).toEqual(["(.*)+ boom"]);
    expect(index.search("ERROR", [entry(1)])).toHaveLength(1);
  });

  it("preview context is ±3 lines with the line number", async () => {
    const lines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
    const index = new TerminalSearchIndex({ capture: async () => lines });
    await index.refresh([entry(1)]);
    const [hit] = index.search("line 5", [entry(1)]);
    expect(hit).toMatchObject({ lineNumber: 5, before: ["line 2", "line 3", "line 4"], after: ["line 6", "line 7", "line 8"] });
  });

  it("keeps the last 2,000 lines and 512 characters per line", async () => {
    const lines = Array.from({ length: 2_500 }, (_, i) => `<${i}>${"x".repeat(600)}`);
    const index = new TerminalSearchIndex({ capture: async () => lines });
    await index.refresh([entry(1)]);
    expect(index.search("x", [entry(1)]).every((hit) => hit.line.length <= 512)).toBe(true);
    expect(index.search("<499>", [entry(1)])).toHaveLength(0);
    expect(index.search("<500>", [entry(1)])).toHaveLength(1);
    expect(index.size.bytes).toBeLessThanOrEqual(SEARCH_LINES_PER_TERMINAL * 512 * 2);
  });

  it("evicts least-recent terminal past the byte cap", async () => {
    const index = new TerminalSearchIndex({ capture: async () => ["y".repeat(500)], maxBytes: 2_500 });
    await index.refresh([entry(1)]);
    await index.refresh([entry(2)]);
    index.search("y", [entry(1)]); // touch 1, so 2 is least recent
    await index.refresh([entry(3)]);
    expect(index.size.terminals).toBe(2);
    expect(index.search("y", [entry(2)])).toHaveLength(0);
    expect(index.search("y", [entry(1)])).toHaveLength(1);
  });

  it("purges an ended terminal", async () => {
    const index = new TerminalSearchIndex({ capture: async () => ["text"] });
    await index.refresh([entry(1), entry(2)]);
    index.retain(new Set([`${entry(2).ref.workspaceId}:${entry(2).ref.tabId}`]));
    expect(index.size.terminals).toBe(1);
  });

  it("a terminal that cannot be read in time makes the result partial, never empty-as-success", async () => {
    const index = new TerminalSearchIndex({ capture: async (e) => (e.number === 2 ? new Promise(() => undefined) : ["hello"]) });
    const started = Date.now();
    const { failed } = await index.refresh([entry(1), entry(2)]);
    expect(failed).toBe(1);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(index.search("hello", [entry(1), entry(2)])).toHaveLength(1);
  }, 10_000);

  // Fault detected (review of #4089): one slow capture held the whole search
  // past the browser's 2 s budget, hiding healthy terminals' matches.
  it("returns healthy matches inside the deadline while slow terminals are still being read", async () => {
    const index = new TerminalSearchIndex({ capture: async (e) => (e.number === 1 ? new Promise(() => undefined) : [`hello ${e.number}`]) });
    const started = Date.now();
    const { failed } = await index.refresh([entry(1), entry(2), entry(3)]);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(failed).toBe(1);
    expect(index.search("hello", [entry(1), entry(2), entry(3)]).map((hit) => hit.entry.number).sort()).toEqual([2, 3]);
  }, 10_000);

  it("bounds the whole refresh, however many terminals are slow", async () => {
    const index = new TerminalSearchIndex({ capture: async () => new Promise(() => undefined) });
    const entries = Array.from({ length: 12 }, (_, i) => entry(i + 1));
    const started = Date.now();
    const { failed } = await index.refresh(entries);
    expect(Date.now() - started).toBeLessThan(1_600);
    expect(failed).toBe(12);
  }, 15_000);

  // Fault detected (review of #4089): a capture that returned null (pane gone,
  // screen read failed) counted as searched.
  it("counts an unreadable terminal as failed", async () => {
    const index = new TerminalSearchIndex({ capture: async (e) => (e.number === 2 ? null : ["text"]) });
    expect(await index.refresh([entry(1), entry(2)])).toEqual({ failed: 1 });
  });

  // Fault detected (review of #4089): name and address matches needed captured text.
  it("finds a terminal by name or address with no text: empty, unreadable or never read", async () => {
    const index = new TerminalSearchIndex({ capture: async (e) => (e.number === 1 ? [] : null) });
    const named = [entry(1, { name: "deploy box" }), entry(2, { name: "deploy worker" }), entry(3, { name: "deploy queue" })];
    await index.refresh(named.slice(0, 2));
    const hits = index.search("deploy", named);
    expect(hits.map((hit) => hit.entry.number).sort()).toEqual([1, 2, 3]);
    expect(hits.every((hit) => hit.line === "" && hit.lineNumber === 1)).toBe(true);
  });

  // Fault detected (review of #4089): the full address shown in the panel
  // (`<computer>:<space>/<n>`) never matched.
  it("matches the full address with this computer's slug, and not another computer's", async () => {
    const index = new TerminalSearchIndex({ capture: async () => ["output"] });
    const entries = [entry(3), entry(4)];
    await index.refresh(entries);
    expect(index.search("main:main/3", entries, "main").map((hit) => hit.entry.number)).toEqual([3]);
    expect(index.search("other:main/3", entries, "main")).toEqual([]);
  });

  it("p95 < 150ms over 200×2000 lines", async () => {
    const lines = Array.from({ length: 2_000 }, (_, i) => `build step ${i} ok ${"z".repeat(80)}`);
    const entries = Array.from({ length: 200 }, (_, i) => entry(i + 1));
    const index = new TerminalSearchIndex({ capture: async () => lines });
    await index.refresh(entries);
    const samples: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const started = performance.now();
      index.search(`step ${1_000 + i} `, entries);
      samples.push(performance.now() - started);
    }
    samples.sort((a, b) => a - b);
    expect(samples).toHaveLength(20);
    expect(samples[Math.floor(samples.length * 0.95) - 1]!).toBeLessThan(150);
  }, 60_000);
});

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe("terminal search service", () => {
  it("the index holds nothing on disk, and filters agents only and since", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "msrch-"));
    roots.push(homePath);
    await mkdir(join(homePath, "system"), { recursive: true });
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace();
    const shell = await store.createTab(workspace.id, { name: "shell", cwd: "" });
    const agent = await store.createTab(workspace.id, { name: "agent", cwd: "", agent: { providerId: "claude" } });
    const before = readdirSync(join(homePath, "system"), { recursive: true }).length;
    const search = createTerminalSearch({
      directory: createTerminalDirectory({ store }),
      capture: async (ref) => [ref.tabId === shell.id ? "deploy done" : "deploy blocked"],
    });
    const all = await search.search({ q: "deploy", limit: 20 });
    expect(all.hits).toHaveLength(2);
    expect(all.searchedTerminals).toBe(2);
    const agents = await search.search({ q: "deploy", limit: 20, agentsOnly: true });
    expect(agents.hits.map((hit) => hit.entry.ref.tabId)).toEqual([agent.id]);
    const byAddress = await search.search({ q: "main:main/1", limit: 20, computer: "main" });
    expect(byAddress.hits.map((hit) => hit.entry.ref.tabId)).toEqual([shell.id]);
    const future = await search.search({ q: "deploy", limit: 20, since: "2099-01-01T00:00:00.000Z" });
    expect(future.hits).toHaveLength(0);
    expect(future.searchedTerminals).toBe(0);
    expect(readdirSync(join(homePath, "system"), { recursive: true }).length).toBe(before);
    expect(existsSync(join(homePath, "system", "terminal-search"))).toBe(false);
  });
});
