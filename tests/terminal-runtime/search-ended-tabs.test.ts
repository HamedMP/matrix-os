// Outcome: text from a terminal that ended, was deleted or was replaced is
// never shown by search again, on a first page or a later one (spec 2772 C2).
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TerminalDirectoryEntry } from "@matrix-os/contracts/terminal-search";
import { terminalTabIncarnation } from "../../packages/terminal-runtime/src/incarnation.js";
import { TerminalSearchIndex } from "../../packages/terminal-runtime/src/search-index.js";
import { createTerminalDirectory } from "../../packages/terminal-runtime/src/terminal-directory.js";
import { createTerminalSearch } from "../../packages/terminal-runtime/src/terminal-search.js";
import { TerminalWorkspaceStore, type EndedTerminalTab } from "../../packages/terminal-runtime/src/workspace-store.js";

function entry(n: number): TerminalDirectoryEntry {
  return {
    ref: { workspaceId: `tws_${"0".repeat(32)}`, tabId: `tt_${String(n).padStart(32, "0")}` },
    name: `tab ${n}`, space: "main", number: n, localAddress: `main/${n}`, status: "running",
    statusAt: "2026-12-08T01:00:00.000Z", cwd: "", updatedAt: `2026-12-08T01:00:${String(n).padStart(2, "0")}.000Z`,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function storeWithTabs(names: string[]) {
  const homePath = await mkdtemp(join(tmpdir(), "msrch-end-"));
  roots.push(homePath);
  await mkdir(join(homePath, "system"), { recursive: true });
  const store = new TerminalWorkspaceStore({ homePath });
  const workspace = await store.ensureWorkspace();
  const tabs = [];
  for (const name of names) tabs.push(await store.createTab(workspace.id, { name, cwd: "" }));
  return { store, workspace, tabs };
}

describe("terminal search index: tab incarnations", () => {
  // Fault detected (Codex review of #4094, P1-6): text was kept by workspace
  // and tab id alone, so a replacement tab with the same ids read its
  // predecessor's cached text.
  it("a replacement tab with the same ids never reads the previous tab's text", async () => {
    let incarnation = "ti_old";
    let text: string[] | null = ["old secret"];
    const index = new TerminalSearchIndex({ capture: async () => text, incarnation: () => incarnation });
    await index.refresh([entry(1)]);
    expect(index.search("old secret", [entry(1)])).toHaveLength(1);
    // The tab is replaced; the new one cannot be read yet.
    incarnation = "ti_new";
    text = null;
    expect(index.holds(entry(1))).toBe(false);
    expect(await index.refresh([entry(1)])).toMatchObject({ failed: 1 });
    expect(index.search("old secret", [entry(1)])).toEqual([]);
  });

  // Fault detected (same review): only a new search purged ended terminals.
  it("forgets a terminal's text when it ends, and cancels and discards a capture of it still running", async () => {
    const slow = deferred<string[] | null>();
    const signals: AbortSignal[] = [];
    const index = new TerminalSearchIndex({
      capture: async (e, signal) => {
        if (e.number === 1) return ["kept text"];
        signals.push(signal);
        return slow.promise;
      },
    });
    await index.refresh([entry(1)]);
    const refreshing = index.refresh([entry(2)]);
    await settle();
    index.end(index.keyOf(entry(1)));
    index.end(index.keyOf(entry(2)));
    expect(index.holds(entry(1))).toBe(false);
    expect(index.size).toEqual({ terminals: 0, bytes: 0 });
    expect(signals[0]!.aborted).toBe(true);
    expect(await refreshing).toMatchObject({ failed: 1 });
    slow.resolve(["late text of an ended tab"]);
    await settle();
    expect(index.holds(entry(2))).toBe(false);
  });

  // Fault this detects: a search that listed the terminal before it ended read
  // and stored its text after the end.
  it("a search that began before the terminal ended does not read it afterwards", async () => {
    let captures = 0;
    const index = new TerminalSearchIndex({ capture: async () => { captures += 1; return ["text"]; } });
    const began = index.generation;
    index.end(index.keyOf(entry(1)));
    expect(await index.refresh([entry(1), entry(2)], began)).toMatchObject({ failed: 1 });
    expect(captures).toBe(1);
    expect(index.holds(entry(1))).toBe(false);
    expect(index.holds(entry(2))).toBe(true);
    // A search that begins after the end reads the terminal again (it restarted).
    expect(await index.refresh([entry(1)])).toMatchObject({ failed: 0 });
    expect(index.holds(entry(1))).toBe(true);
  });

  it("remembers a bounded number of ends and fails closed for a search older than that", async () => {
    const index = new TerminalSearchIndex({ capture: async () => ["text"] });
    const began = index.generation;
    for (let n = 2; n <= 1_100; n += 1) index.end(index.keyOf(entry(n)));
    // The end of terminal 2 is no longer remembered, so the old search trusts nothing.
    expect(index.endedSince(index.keyOf(entry(2)), began)).toBe(true);
    expect(index.endedSince(index.keyOf(entry(1)), began)).toBe(true);
    expect(index.endedSince(index.keyOf(entry(1)), index.generation)).toBe(false);
  });
});

describe("terminal search: ended, deleted and replaced tabs", () => {
  it("the store reports each tab that exits or is deleted, with its incarnation", async () => {
    const { store, workspace, tabs } = await storeWithTabs(["one", "two", "three"]);
    const runtime = await store.getRuntimeWorkspace(workspace.id);
    const incarnations = tabs.map((tab) => terminalTabIncarnation(runtime!.tabs[tab.id]!));
    const ended: EndedTerminalTab[] = [];
    store.onTabEnded((tab) => ended.push(tab));
    await store.markTabExited({ workspaceId: workspace.id, tabId: tabs[0]!.id }, 0);
    await store.removeTab({ workspaceId: workspace.id, tabId: tabs[1]!.id });
    await store.removeWorkspace(workspace.id);
    expect(ended).toEqual([
      { workspaceId: workspace.id, tabId: tabs[0]!.id, incarnation: incarnations[0] },
      { workspaceId: workspace.id, tabId: tabs[1]!.id, incarnation: incarnations[1] },
      { workspaceId: workspace.id, tabId: tabs[0]!.id, incarnation: incarnations[0] },
      { workspaceId: workspace.id, tabId: tabs[2]!.id, incarnation: incarnations[2] },
    ]);
  });

  // Fault detected (Codex review of #4094, P1-6): later pages read a result
  // set fixed by the first page and never noticed a tab had ended, so they
  // showed its output.
  it.each(["exit", "delete", "workspace delete"] as const)("a later page shows nothing from a tab ended by %s after the first page", async (how) => {
    const { store, workspace, tabs } = await storeWithTabs(["one", "two", "three"]);
    const [one, two, three] = tabs as [typeof tabs[0], typeof tabs[0], typeof tabs[0]];
    const search = createTerminalSearch({
      directory: createTerminalDirectory({ store }),
      ends: store,
      capture: async (ref) => [`needle ${ref.tabId} a`, `needle ${ref.tabId} b`],
    });
    const first = await search.search({ q: "needle", limit: 2 });
    expect(first.hits).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const shown = first.hits[0]!.entry.ref.tabId;
    const rest = [one, two, three].filter((tab) => tab.id !== shown);
    const ending = rest[0]!;
    if (how === "exit") await store.markTabExited({ workspaceId: workspace.id, tabId: ending.id }, 0);
    else if (how === "delete") await store.removeTab({ workspaceId: workspace.id, tabId: ending.id });
    else await store.removeWorkspace(workspace.id);
    expect(search.index.size.terminals).toBe(how === "workspace delete" ? 0 : 2);
    const second = await search.search({ q: "needle", limit: 2, cursor: first.nextCursor! });
    const survivors = how === "workspace delete" ? [] : [rest[1]!.id, rest[1]!.id];
    expect(second.hits.map((hit) => hit.entry.ref.tabId)).toEqual(survivors);
    expect(second.nextCursor).toBeNull();
    search.close();
  });

  it("a later page still fills up to its limit past an ended tab's hits, without repeating or skipping", async () => {
    const entries = [1, 2, 3, 4].map(entry);
    const search = createTerminalSearch({
      directory: { listIncarnated: async () => entries.map((e) => ({ entry: e, incarnation: `ti_${e.number}` })) },
      capture: async (ref) => [`needle ${ref.tabId.slice(-1)} a`, `needle ${ref.tabId.slice(-1)} b`],
    });
    const first = await search.search({ q: "needle", limit: 3 });
    expect(first.hits.map((hit) => hit.line)).toEqual(["needle 4 b", "needle 4 a", "needle 3 b"]);
    search.tabEnded({ ...entry(2).ref, incarnation: "ti_2" });
    // An end of another incarnation of terminal 1 is not this terminal's end.
    search.tabEnded({ ...entry(1).ref, incarnation: "ti_other" });
    const second = await search.search({ q: "needle", limit: 3, cursor: first.nextCursor! });
    expect(second.hits.map((hit) => hit.line)).toEqual(["needle 3 a", "needle 1 b", "needle 1 a"]);
    expect(second.nextCursor).toBeNull();
    expect(second.partial).toBe(false);
  });

  it("a search already reading terminals leaves out one that ends meanwhile", async () => {
    const listed = deferred<Array<{ entry: TerminalDirectoryEntry; incarnation: string }>>();
    const search = createTerminalSearch({
      directory: { listIncarnated: () => listed.promise },
      capture: async (ref) => [`needle ${ref.tabId.slice(-1)}`],
    });
    const searching = search.search({ q: "needle", limit: 20 });
    await settle();
    // Terminal 1 ends after the directory read it and before the search reads its text.
    search.tabEnded({ ...entry(1).ref, incarnation: "ti_1" });
    listed.resolve([1, 2].map((n) => ({ entry: entry(n), incarnation: `ti_${n}` })));
    const result = await searching;
    expect(result.hits.map((hit) => hit.line)).toEqual(["needle 2"]);
    expect(result.searchedTerminals).toBe(1);
    expect(result.partial).toBe(false);
    expect(search.index.size.terminals).toBe(1);
  });

  it("a replacement tab with the same ids shows none of the previous tab's output", async () => {
    let incarnation = "ti_old";
    let text: string[] | null = ["old output"];
    const search = createTerminalSearch({
      directory: { listIncarnated: async () => [{ entry: entry(1), incarnation }] },
      capture: async () => text,
    });
    expect((await search.search({ q: "old output", limit: 20 })).hits).toHaveLength(1);
    incarnation = "ti_new";
    text = null;
    const after = await search.search({ q: "old output", limit: 20 });
    expect(after.hits).toEqual([]);
    expect(after.partial).toBe(true);
    // The previous tab's text is purged, not just unreachable.
    expect(search.index.size).toEqual({ terminals: 0, bytes: 0 });
  });
});
