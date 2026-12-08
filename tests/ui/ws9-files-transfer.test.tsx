// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import {
  FilesExplorer,
  TransferPanel,
  clearFilesListingCacheForTests,
  createGatewayFilesProvider,
  relayTransfer,
  type FilesComputer,
} from "../../packages/ui/src/files";
import { useTransfer } from "../../packages/ui/src/files/use-transfer";

// jsdom has no <dialog> modal API; the shared Dialog needs it.
HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };

/** A home's own entries, without the gateway's owner-file publish lock directory (`.cache`). */
const homeEntries = (home: string) => readdirSync(home).filter((name) => name !== ".cache").sort();

const homes: string[] = [];

function makeComputer(id: string, name: string, files: Record<string, string> = {}, failWrites = false): { computer: FilesComputer; home: string } {
  const home = mkdtempSync(join(tmpdir(), "ws9-transfer-"));
  homes.push(home);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(home, path, ".."), { recursive: true });
    writeFileSync(join(home, path), content);
  }
  const app = new Hono();
  registerFileRoutes(app, { homePath: home });
  const provider = createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (failWrites && init?.method === "PUT" && url.pathname === "/api/files/blob" && url.searchParams.get("path")?.endsWith("b.txt")) {
      return new Response("{}", { status: 500 });
    }
    const body = init?.body instanceof Blob ? await init.body.arrayBuffer() : init?.body;
    return app.request(`${url.pathname}${url.search}`, { method: init?.method, headers: init?.headers, body: body as BodyInit | undefined });
  }) as typeof fetch);
  return { computer: { id, name, kind: "cloud", status: "online", provider }, home };
}

afterEach(() => {
  cleanup();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const entry = (name: string, type: "file" | "directory" = "file", size = 1) => ({ name, type, gitStatus: null, size });

describe("WS-9 B5 relay copy and move between computers", () => {
  it("copies a folder tree to another computer", async () => {
    const source = makeComputer("computer:a", "Main", { "docs/a.txt": "A", "docs/sub/b.txt": "BB" });
    const dest = makeComputer("computer:b", "Build");
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "docs", entry: entry("docs", "directory") }],
      destFolder: "", move: false, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: false }),
    });
    expect(result).toMatchObject({ status: "done", copied: 2, sourceRemoved: false });
    expect(readFileSync(join(dest.home, "docs/sub/b.txt"), "utf8")).toBe("BB");
    expect(existsSync(join(source.home, "docs/a.txt"))).toBe(true);
  });

  it("resolves N conflicts with one 'Apply to all' answer", async () => {
    const source = makeComputer("computer:a", "Main", { "x/1.txt": "new1", "x/2.txt": "new2", "x/3.txt": "new3" });
    const dest = makeComputer("computer:b", "Build", { "x/1.txt": "old1", "x/2.txt": "old2", "x/3.txt": "old3" });
    let asked = 0;
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "x", entry: entry("x", "directory") }],
      destFolder: "", move: false, signal: new AbortController().signal, onProgress: () => {},
      onConflict: async () => { asked += 1; return { action: "replace", applyToAll: true }; },
    });
    expect(asked).toBe(1);
    expect(result.copied).toBe(3);
    expect(["1", "2", "3"].map((n) => readFileSync(join(dest.home, `x/${n}.txt`), "utf8"))).toEqual(["new1", "new2", "new3"]);
  });

  it("keeps both by writing a numbered copy", async () => {
    const source = makeComputer("computer:a", "Main", { "r.md": "new" });
    const dest = makeComputer("computer:b", "Build", { "r.md": "old" });
    await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "r.md", entry: entry("r.md") }],
      destFolder: "", move: false, signal: new AbortController().signal, onProgress: () => {},
      onConflict: async () => ({ action: "keep_both", applyToAll: false }),
    });
    expect(homeEntries(dest.home)).toEqual(["r (2).md", "r.md"]);
    expect(readFileSync(join(dest.home, "r.md"), "utf8")).toBe("old");
  });

  it("a move removes the source files only when every entry arrived; a partial failure leaves it intact", async () => {
    const okSource = makeComputer("computer:a", "Main", { "m/a.txt": "a" });
    const okDest = makeComputer("computer:b", "Build");
    const moved = await relayTransfer({
      source: okSource.computer, dest: okDest.computer, entries: [{ path: "m", entry: entry("m", "directory") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(moved).toMatchObject({ status: "done", sourceFilesRemoved: 1, sourceFilesKept: 0, sourceFoldersKept: 1 });
    expect(existsSync(join(okSource.home, "m/a.txt"))).toBe(false);
    expect(readFileSync(join(okDest.home, "m/a.txt"), "utf8")).toBe("a");

    const source = makeComputer("computer:c", "Main", { "p/a.txt": "a", "p/b.txt": "b" });
    const dest = makeComputer("computer:d", "Build", {}, true);
    const partial = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "p", entry: entry("p", "directory") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(partial.status).toBe("failed");
    expect(partial.sourceRemoved).toBe(false);
    expect(readdirSync(join(source.home, "p")).sort()).toEqual(["a.txt", "b.txt"]);
  });

  it("keeps the source of a move when Keep both runs out of names", async () => {
    const taken: Record<string, string> = { "r.md": "old" };
    for (let n = 2; n < 100; n += 1) taken[`r (${n}).md`] = "old";
    const source = makeComputer("computer:a", "Main", { "r.md": "new" });
    const dest = makeComputer("computer:b", "Build", taken);
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "r.md", entry: entry("r.md") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {},
      onConflict: async () => ({ action: "keep_both", applyToAll: false }),
    });
    expect(result).toMatchObject({ status: "failed", sourceRemoved: false });
    expect(result.failed).toEqual([{ path: "r.md", reason: "name_taken" }]);
    expect(readFileSync(join(source.home, "r.md"), "utf8")).toBe("new");
  });

  it("a move leaves a file that appeared in the source while copying where it is", async () => {
    const source = makeComputer("computer:a", "Main", { "m/a.txt": "a" });
    const dest = makeComputer("computer:b", "Build");
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "m", entry: entry("m", "directory") }],
      destFolder: "", move: true, signal: new AbortController().signal,
      // An agent saves a new file into the source folder mid-move.
      onProgress: (progress) => { if (progress.doneEntries === 1) writeFileSync(join(source.home, "m/late.txt"), "late"); },
      onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result).toMatchObject({ status: "done", sourceRemoved: false, sourceFilesRemoved: 1, sourceFoldersKept: 1 });
    expect(readFileSync(join(source.home, "m/late.txt"), "utf8")).toBe("late");
    expect(existsSync(join(source.home, "m/a.txt"))).toBe(false);
  });

  it("a move never trashes hidden files, symlinks or folders it did not copy", async () => {
    const source = makeComputer("computer:a", "Main", { "m/a.txt": "a", "m/.env": "SECRET=1", "m/sub/b.txt": "b", "m/sub/.keep": "" });
    symlinkSync(join(source.home, "m/a.txt"), join(source.home, "m/link.txt"));
    const dest = makeComputer("computer:b", "Build");
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "m", entry: entry("m", "directory") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result).toMatchObject({ status: "done", copied: 2, sourceRemoved: false, sourceFilesRemoved: 2, sourceFilesKept: 0, sourceFoldersKept: 2 });
    // Only what arrived on the other computer left this one.
    expect(readdirSync(join(dest.home, "m")).sort()).toEqual(["a.txt", "sub"]);
    expect(readdirSync(join(source.home, "m")).sort()).toEqual([".env", "link.txt", "sub"]);
    expect(readFileSync(join(source.home, "m/.env"), "utf8")).toBe("SECRET=1");
    expect(readdirSync(join(source.home, "m/sub"))).toEqual([".keep"]);
  });

  it("a move keeps a file that was edited after its copy, even when its size is the same", async () => {
    const source = makeComputer("computer:a", "Main", { "m/a.txt": "aaaa", "m/b.txt": "bbbb" });
    const dest = makeComputer("computer:b", "Build");
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "m", entry: entry("m", "directory") }],
      destFolder: "", move: true, signal: new AbortController().signal,
      onProgress: (progress) => {
        if (progress.doneEntries !== 1 || progress.current !== "m/a.txt") return;
        writeFileSync(join(source.home, "m/a.txt"), "zzzz");
        utimesSync(join(source.home, "m/a.txt"), new Date(), new Date(Date.now() + 5_000));
      },
      onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result).toMatchObject({ status: "done", sourceRemoved: false, sourceChanged: true, sourceFilesRemoved: 1, sourceFilesKept: 1 });
    expect(readFileSync(join(source.home, "m/a.txt"), "utf8")).toBe("zzzz");
    expect(existsSync(join(source.home, "m/b.txt"))).toBe(false);
    expect(readFileSync(join(dest.home, "m/a.txt"), "utf8")).toBe("aaaa");
  });

  // Detects: a move trashing a revision it never copied (edited after the copy, same size and modified time).
  it("a move keeps a file whose bytes changed after its copy when size and modified time still match", async () => {
    const source = makeComputer("computer:a", "Main", { "m/a.txt": "aaaa", "m/b.txt": "bbbb" });
    const dest = makeComputer("computer:b", "Build");
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "m", entry: entry("m", "directory") }],
      destFolder: "", move: true, signal: new AbortController().signal,
      onProgress: (progress) => {
        if (progress.doneEntries !== 1 || progress.current !== "m/a.txt") return;
        const before = statSync(join(source.home, "m/a.txt"));
        writeFileSync(join(source.home, "m/a.txt"), "zzzz");
        utimesSync(join(source.home, "m/a.txt"), before.atime, before.mtime);
      },
      onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result).toMatchObject({ status: "done", sourceRemoved: false, sourceChanged: true, sourceFilesRemoved: 1, sourceFilesKept: 1 });
    expect(readFileSync(join(source.home, "m/a.txt"), "utf8")).toBe("zzzz");
    expect(readFileSync(join(dest.home, "m/a.txt"), "utf8")).toBe("aaaa");
  });

  it("a move returns the Trash receipt of every file it removed, and they restore the source", async () => {
    const source = makeComputer("computer:a", "Main", { "m/a.txt": "a", "m/b.txt": "b" });
    const dest = makeComputer("computer:b", "Build");
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "m", entry: entry("m", "directory") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result.sourceTrashReceipts?.map((item) => item.path).sort()).toEqual(["m/a.txt", "m/b.txt"]);
    expect(readdirSync(join(source.home, "m"))).toEqual([]);
    for (const item of result.sourceTrashReceipts ?? []) await source.computer.provider!.mutate!.restore(item.receipt);
    expect(readdirSync(join(source.home, "m")).sort()).toEqual(["a.txt", "b.txt"]);
  });

  // Detects: a source file trashed on its computer while the relay, having lost the answer, reports it kept and holds no receipt.
  it("recovers the Trash receipt when the answer to a committed removal is lost, and when the move is cancelled mid-removal", async () => {
    /** A source whose first conditional trash commits on the computer but never answers. */
    function lossy(source: ReturnType<typeof makeComputer>, lose: () => Error) {
      const mutate = source.computer.provider!.mutate!;
      let lost = false;
      const calls: Array<{ key?: string; recoverOnly?: boolean }> = [];
      const trashIfUnchanged: NonNullable<typeof mutate.trashIfUnchanged> = async (path, expect, signal, options) => {
        calls.push({ ...options });
        const answer = await mutate.trashIfUnchanged!(path, expect, undefined, options);
        if (!lost) { lost = true; throw lose(); }
        void signal;
        return answer;
      };
      return { calls, computer: { ...source.computer, provider: { ...source.computer.provider!, mutate: { ...mutate, trashIfUnchanged } } } };
    }
    const { FilesProviderError } = await import("../../packages/ui/src/files");

    const offline = makeComputer("computer:a", "Main", { "r.md": "new" });
    const dest = makeComputer("computer:b", "Build");
    const dropped = lossy(offline, () => new FilesProviderError("offline"));
    const moved = await relayTransfer({
      source: dropped.computer, dest: dest.computer, entries: [{ path: "r.md", entry: entry("r.md") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(moved).toMatchObject({ status: "done", sourceRemoved: true, sourceFilesRemoved: 1, sourceFilesKept: 0 });
    expect(dropped.calls).toHaveLength(2);
    expect(dropped.calls[0]!.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(dropped.calls[1]).toEqual({ key: dropped.calls[0]!.key, recoverOnly: false });
    await offline.computer.provider!.mutate!.restore(moved.sourceTrashReceipts![0]!.receipt);
    expect(readFileSync(join(offline.home, "r.md"), "utf8")).toBe("new");

    const cancelled = makeComputer("computer:c", "Main", { "s.md": "second", "t.md": "third" });
    const controller = new AbortController();
    const aborted = lossy(cancelled, () => { controller.abort(); return new DOMException("Cancelled", "AbortError"); });
    const stopped = await relayTransfer({
      source: aborted.computer, dest: makeComputer("computer:d", "Build").computer,
      entries: [{ path: "s.md", entry: entry("s.md") }, { path: "t.md", entry: entry("t.md") }],
      destFolder: "", move: true, signal: controller.signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(stopped.status).toBe("cancelled");
    // After a cancel the repeat only asks what happened; it must never trash on its own.
    expect(aborted.calls[1]).toEqual({ key: aborted.calls[0]!.key, recoverOnly: true });
    expect(aborted.calls).toHaveLength(2);
    expect(stopped.sourceTrashReceipts?.map((item) => item.path)).toEqual(["s.md"]);
    expect(existsSync(join(cancelled.home, "t.md"))).toBe(true);
  });

  it("a move keeps every source file on a computer that cannot trash conditionally", async () => {
    const source = makeComputer("computer:a", "Main", { "r.md": "new" });
    const dest = makeComputer("computer:b", "Build");
    const { trashIfUnchanged: _conditional, ...plainMutations } = source.computer.provider!.mutate!;
    const result = await relayTransfer({
      source: { ...source.computer, provider: { ...source.computer.provider!, mutate: plainMutations } }, dest: dest.computer,
      entries: [{ path: "r.md", entry: entry("r.md") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result).toMatchObject({ status: "done", copied: 1, sourceRemoved: false, sourceFilesRemoved: 0, sourceFilesKept: 1 });
    expect(readFileSync(join(source.home, "r.md"), "utf8")).toBe("new");
  });

  it("a move of single files removes them, also on a computer that can only list", async () => {
    const source = makeComputer("computer:a", "Main", { "r.md": "new", "s.md": "second" });
    const dest = makeComputer("computer:b", "Build");
    const moved = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "r.md", entry: entry("r.md") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(moved).toMatchObject({ status: "done", sourceRemoved: true, sourceFilesRemoved: 1, sourceFoldersKept: 0 });
    expect(existsSync(join(source.home, "r.md"))).toBe(false);

    const { stat: _stat, ...listOnly } = source.computer.provider!;
    const again = await relayTransfer({
      source: { ...source.computer, provider: listOnly }, dest: dest.computer, entries: [{ path: "s.md", entry: entry("s.md") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(again).toMatchObject({ status: "done", sourceRemoved: true, sourceFilesRemoved: 1 });
    expect(existsSync(join(source.home, "s.md"))).toBe(false);
    expect(readFileSync(join(dest.home, "s.md"), "utf8")).toBe("second");
  });

  it("puts a move's originals back from Trash, keeping the copies (Codex r2 P0)", async () => {
    const source = makeComputer("computer:a", "Main", { "m/a.txt": "a", "m/b.txt": "b" });
    const dest = makeComputer("computer:b", "Build");
    const hook = renderHook(() => useTransfer(() => {}));
    act(() => hook.result.current.start(source.computer, dest.computer, [{ path: "m", entry: entry("m", "directory") }], "", true));
    await waitFor(() => expect(hook.result.current.state?.result?.status).toBe("done"));
    expect(readdirSync(join(source.home, "m"))).toEqual([]);
    act(() => hook.result.current.putOriginalsBack());
    await waitFor(() => expect(hook.result.current.state?.putBack).toBe("done"));
    expect(readdirSync(join(source.home, "m")).sort()).toEqual(["a.txt", "b.txt"]);
    expect(readFileSync(join(dest.home, "m", "a.txt"), "utf8")).toBe("a");
  });

  it("offers Put originals back after a move that trashed files", () => {
    const result = { status: "done" as const, copied: 1, skipped: 0, failed: [], sourceRemoved: true, sourceFilesRemoved: 1, sourceFilesKept: 0, sourceFoldersKept: 0,
      sourceTrashReceipts: [{ path: "a.txt", receipt: { trashPath: ".trash/a.txt" } }] };
    const putBack: string[] = [];
    const { rerender } = render(<TransferPanel from="Main" to="Build" move progress={null} result={result} onCancel={() => {}} onDismiss={() => {}} onPutOriginalsBack={() => putBack.push("go")} />);
    fireEvent.click(screen.getByRole("button", { name: "Put originals back" }));
    expect(putBack).toEqual(["go"]);
    rerender(<TransferPanel from="Main" to="Build" move progress={null} result={result} putBack="done" onCancel={() => {}} onDismiss={() => {}} onPutOriginalsBack={() => {}} />);
    expect(screen.queryByRole("button", { name: "Put originals back" })).toBeNull();
    expect(screen.getByRole("status", { name: "Transfer" }).textContent).toContain("Originals are back on Main; the copies on Build stay");
  });

  it("says what a move left behind", () => {
    const base = { status: "done" as const, copied: 3, skipped: 0, failed: [], sourceRemoved: false };
    const { rerender } = render(<TransferPanel from="Main" to="Build" move progress={null} result={{ ...base, sourceFilesRemoved: 3, sourceFilesKept: 0, sourceFoldersKept: 2 }} onCancel={() => {}} onDismiss={() => {}} />);
    expect(screen.getByRole("status", { name: "Transfer" }).textContent).toContain("Moved 3 files; folders kept");
    rerender(<TransferPanel from="Main" to="Build" move progress={null} result={{ ...base, sourceChanged: true, sourceFilesRemoved: 2, sourceFilesKept: 1, sourceFoldersKept: 0 }} onCancel={() => {}} onDismiss={() => {}} />);
    const text = screen.getByRole("status", { name: "Transfer" }).textContent ?? "";
    expect(text).toContain("Moved 2 files");
    expect(text).not.toContain("folders kept");
    expect(text).toContain("1 changed while moving and was kept");
  });

  it("reports a folder that can't be created instead of moving past it", async () => {
    const source = makeComputer("computer:a", "Main", {});
    mkdirSync(join(source.home, "empty"));
    const dest = makeComputer("computer:b", "Build");
    const refusing = { ...dest.computer, provider: { ...dest.computer.provider!, mutate: { ...dest.computer.provider!.mutate!, mkdir: async () => { const { FilesProviderError } = await import("../../packages/ui/src/files"); throw new FilesProviderError("no_access"); } } } };
    const result = await relayTransfer({
      source: source.computer, dest: refusing, entries: [{ path: "empty", entry: entry("empty", "directory") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result).toMatchObject({ status: "failed", sourceRemoved: false });
    expect(existsSync(join(source.home, "empty"))).toBe(true);
  });

  // Detects: relay writes the destination cannot tell from ordinary saves, so its kill switch cannot refuse them.
  it("marks every folder and file it writes on the destination as a transfer, and passes its cancel signal", async () => {
    const source = makeComputer("computer:a", "Main", { "t/a.txt": "a", "top.txt": "top" });
    const dest = makeComputer("computer:b", "Build", { "into/keep.txt": "k" });
    const seen: Array<{ kind: string; path: string; transfer: unknown; signal: boolean }> = [];
    const mutate = dest.computer.provider!.mutate!;
    const watched = { ...dest.computer, provider: { ...dest.computer.provider!, mutate: {
      ...mutate,
      mkdir: (path: string, options?: { signal?: AbortSignal; transfer?: boolean }) => { seen.push({ kind: "mkdir", path, transfer: options?.transfer, signal: options?.signal instanceof AbortSignal }); return mutate.mkdir(path, options); },
      write: (path: string, data: Blob, options: { replace: boolean; signal?: AbortSignal; transfer?: boolean }) => { seen.push({ kind: "write", path, transfer: options.transfer, signal: options.signal instanceof AbortSignal }); return mutate.write(path, data, options); },
    } } };
    const result = await relayTransfer({
      source: source.computer, dest: watched, entries: [{ path: "t", entry: entry("t", "directory") }, { path: "top.txt", entry: entry("top.txt") }],
      destFolder: "into", move: false, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result).toMatchObject({ status: "done", copied: 2 });
    expect(seen).toEqual([
      { kind: "mkdir", path: "into", transfer: true, signal: true },
      { kind: "mkdir", path: "into/t", transfer: true, signal: true },
      { kind: "write", path: "into/top.txt", transfer: true, signal: true },
      { kind: "write", path: "into/t/a.txt", transfer: true, signal: true },
    ]);
  });

  it("a destination whose transfers are switched off refuses the relay's writes", async () => {
    const source = makeComputer("computer:a", "Main", { "t/a.txt": "a" });
    const home = mkdtempSync(join(tmpdir(), "ws9-transfer-off-"));
    homes.push(home);
    const app = new Hono();
    registerFileRoutes(app, { homePath: home, transfersEnabled: async () => false });
    const provider = createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const body = init?.body instanceof Blob ? await init.body.arrayBuffer() : init?.body;
      return app.request(`${url.pathname}${url.search}`, { method: init?.method, headers: init?.headers, body: body as BodyInit | undefined });
    }) as typeof fetch);
    const result = await relayTransfer({
      source: source.computer, dest: { id: "computer:b", name: "Build", kind: "cloud", status: "online", provider },
      entries: [{ path: "t", entry: entry("t", "directory") }],
      destFolder: "", move: true, signal: new AbortController().signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result.status).toBe("failed");
    expect(homeEntries(home)).toEqual([]);
    expect(readFileSync(join(source.home, "t/a.txt"), "utf8")).toBe("a");
  });

  // Detects: a cancelled (or kill-switched) transfer that keeps creating folders on the destination.
  it("stops creating folders once cancelled", async () => {
    const source = makeComputer("computer:a", "Main", { "t/one/a.txt": "a", "t/two/b.txt": "b" });
    const dest = makeComputer("computer:b", "Build");
    const controller = new AbortController();
    const made: string[] = [];
    const mutate = dest.computer.provider!.mutate!;
    const cancelling = { ...dest.computer, provider: { ...dest.computer.provider!, mutate: { ...mutate, mkdir: async (path: string) => { made.push(path); await mutate.mkdir(path); controller.abort(); } } } };
    const result = await relayTransfer({
      source: source.computer, dest: cancelling, entries: [{ path: "t", entry: entry("t", "directory") }],
      destFolder: "", move: true, signal: controller.signal, onProgress: () => {}, onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result).toMatchObject({ status: "cancelled", copied: 0 });
    expect(made).toEqual(["t"]);
    expect(readdirSync(join(dest.home, "t"))).toEqual([]);
    expect(readFileSync(join(source.home, "t/one/a.txt"), "utf8")).toBe("a");
  });

  it("a move cancelled while its last file is written trashes nothing on the source", async () => {
    const source = makeComputer("computer:a", "Main", { "r.md": "new" });
    const dest = makeComputer("computer:b", "Build");
    const controller = new AbortController();
    let asked = 0;
    const mutate = source.computer.provider!.mutate!;
    const watched = { ...source.computer, provider: { ...source.computer.provider!, mutate: { ...mutate, trashIfUnchanged: async (...args: Parameters<NonNullable<typeof mutate.trashIfUnchanged>>) => { asked += 1; return mutate.trashIfUnchanged!(...args); } } } };
    const result = await relayTransfer({
      source: watched, dest: dest.computer, entries: [{ path: "r.md", entry: entry("r.md") }],
      destFolder: "", move: true, signal: controller.signal,
      onProgress: (progress) => { if (progress.doneEntries === 1) controller.abort(); },
      onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result.status).toBe("cancelled");
    expect(asked).toBe(0);
    expect(readFileSync(join(source.home, "r.md"), "utf8")).toBe("new");
  });

  it("stops on Cancel", async () => {
    const source = makeComputer("computer:a", "Main", { "c/1.txt": "1", "c/2.txt": "2" });
    const dest = makeComputer("computer:b", "Build");
    const controller = new AbortController();
    const result = await relayTransfer({
      source: source.computer, dest: dest.computer, entries: [{ path: "c", entry: entry("c", "directory") }],
      destFolder: "", move: false, signal: controller.signal,
      onProgress: (progress) => { if (progress.doneEntries === 1) controller.abort(); },
      onConflict: async () => ({ action: "skip", applyToAll: true }),
    });
    expect(result.status).toBe("cancelled");
    expect(result.copied).toBe(1);
  });
});

describe("WS-9 B5 Copy to from the Files menu", () => {
  beforeEach(() => clearFilesListingCacheForTests());

  it("offers no Copy to / Move to while the transfer kill switch is on", async () => {
    const main = makeComputer("computer:a", "Main computer", { "plan.md": "mine" });
    const build = makeComputer("computer:b", "Build box");
    render(<FilesExplorer computers={[main.computer, build.computer]} transfersDisabled />);
    const row = await waitFor(() => {
      const element = document.querySelector("[data-file-row='plan.md']");
      if (!element) throw new Error("not yet");
      return element;
    });
    fireEvent.contextMenu(row);
    await screen.findByRole("menuitem", { name: /Move to Trash/ });
    expect(screen.queryByRole("menuitem", { name: /Copy to/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /^Move to$/ })).toBeNull();
  });

  it("copies through the menu, shows the route and asks about a conflict", async () => {
    const main = makeComputer("computer:a", "Main computer", { "plan.md": "mine" });
    const build = makeComputer("computer:b", "Build box", { "plan.md": "theirs" });
    render(<FilesExplorer computers={[main.computer, build.computer]} />);
    // Each step is a real gateway round trip (listing, stat, read, write); allow for a loaded machine.
    const slow = { timeout: 5000 };
    const row = await waitFor(() => {
      const element = document.querySelector("[data-file-row='plan.md']");
      if (!element) throw new Error("not yet");
      return element;
    }, slow);
    fireEvent.contextMenu(row);
    const copyTo = await screen.findByRole("menuitem", { name: /Copy to/ }, slow);
    fireEvent.keyDown(copyTo, { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Build box" }, slow));
    const dialog = await screen.findByRole("dialog", { name: "File already exists" }, slow);
    expect(dialog.textContent).toContain("already exists on Build box");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep both" }));
    const panel = await screen.findByRole("status", { name: "Transfer" }, slow);
    expect(panel.textContent).toContain("Main computer");
    expect(panel.textContent).toContain("Build box");
    await waitFor(() => expect(panel.querySelector("[data-transfer-result='done']")).toBeTruthy(), slow);
    expect(homeEntries(build.home)).toEqual(["plan (2).md", "plan.md"]);
  });
});
