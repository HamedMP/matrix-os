import * as fs from "node:fs/promises";
import { copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runEngineOperation } from "../../../../packages/gateway/src/office/engine-operations";
import type { OfficeEngine } from "../../../../packages/gateway/src/office/engine-pool";
import { OFFICE_THUMBNAIL_MAX_FILE_BYTES, OfficeThumbnailCache, createOfficeThumbnailer } from "../../../../packages/gateway/src/office/home/thumbnail";
import { FIXTURES } from "../helpers";

vi.mock("node:fs/promises", async (original) => ({ ...await original<typeof import("node:fs/promises")>() }));

let home: string;
const runs: string[] = [];
const engine: OfficeEngine = {
  run: (operation, input) => { runs.push(operation); return runEngineOperation(operation, input); },
  close: async () => undefined,
};

beforeEach(async () => {
  runs.length = 0;
  home = await mkdtemp(join(tmpdir(), "office-thumb-"));
  await mkdir(join(home, "docs"));
  await copyFile(join(FIXTURES, "contract.docx"), join(home, "docs", "contract.docx"));
  await copyFile(join(FIXTURES, "model.xlsx"), join(home, "docs", "model.xlsx"));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

describe("OfficeThumbnailCache", () => {
  // Fault: the cache grows without bound.
  it("holds at most its cap and evicts the least recently used", () => {
    const cache = new OfficeThumbnailCache(256);
    const value = { kind: "sheet" as const, cols: 0, rows: 0, filled: "", headerRow: false };
    for (let i = 0; i < 300; i++) cache.set(`k${i}`, value);
    expect(cache.size).toBe(256);
    expect(cache.get("k0")).toBeNull();
    expect(cache.get("k299")).toEqual(value);
  });

  // Fault: a stale thumbnail is served forever, or shutdown leaves entries behind.
  it("expires entries after the TTL and clears on shutdown", () => {
    let now = 0;
    const cache = new OfficeThumbnailCache(4, 1_000, () => now);
    const value = { kind: "sheet" as const, cols: 0, rows: 0, filled: "", headerRow: false };
    cache.set("a", value);
    now = 999;
    expect(cache.get("a")).toEqual(value);
    now = 2_100;
    expect(cache.get("a")).toBeNull();
    cache.set("b", value);
    cache.clear();
    expect(cache.size).toBe(0);
  });
});

describe("createOfficeThumbnailer", () => {
  // Fault: every card request reruns the engine, or a changed file keeps its old thumbnail.
  it("builds once per file version and again after the file changes", async () => {
    const thumbnail = createOfficeThumbnailer({ homePath: home, engine });
    const first = await thumbnail("docs/contract.docx");
    expect(first.kind).toBe("document");
    await thumbnail("docs/contract.docx");
    expect(runs).toEqual(["documentThumbnail"]);
    await utimes(join(home, "docs", "contract.docx"), new Date(), new Date(Date.now() + 5_000));
    await thumbnail("docs/contract.docx");
    expect(runs).toEqual(["documentThumbnail", "documentThumbnail"]);
    expect((await thumbnail("docs/model.xlsx")).kind).toBe("sheet");
  });

  // Fault (Codex r8 P2): a warm card reads the whole file (up to 10 MiB) before the cache is asked.
  it("answers a warm thumbnail from the file version without opening the file", async () => {
    const thumbnail = createOfficeThumbnailer({ homePath: home, engine });
    const first = await thumbnail("docs/contract.docx");
    const open = vi.spyOn(fs, "open");
    expect(await thumbnail("docs/contract.docx")).toEqual(first);
    expect(open).not.toHaveBeenCalled();
    // A changed file is a miss: it is read through its descriptor again.
    await utimes(join(home, "docs", "contract.docx"), new Date(), new Date(Date.now() + 5_000));
    await thumbnail("docs/contract.docx");
    expect(open).toHaveBeenCalledTimes(1);
    expect(runs).toEqual(["documentThumbnail", "documentThumbnail"]);
  });

  // Fault: a missing file, an escaping path or an unsupported type reaches the engine.
  it("refuses missing, escaping and unsupported paths without running the engine", async () => {
    await writeFile(join(home, "docs", "notes.txt"), "x");
    const thumbnail = createOfficeThumbnailer({ homePath: home, engine });
    await expect(thumbnail("docs/nope.docx")).rejects.toMatchObject({ code: "not_found" });
    await expect(thumbnail("docs/notes.txt")).rejects.toMatchObject({ code: "invalid_request" });
    expect(runs).toEqual([]);
  });

  // Fault (Codex P1): the size was checked with one stat and the file read again unbounded.
  it("refuses a file over the cap, read through one descriptor, without running the engine", async () => {
    await writeFile(join(home, "docs", "huge.docx"), Buffer.alloc(OFFICE_THUMBNAIL_MAX_FILE_BYTES + 1));
    const thumbnail = createOfficeThumbnailer({ homePath: home, engine });
    await expect(thumbnail("docs/huge.docx")).rejects.toMatchObject({ code: "too_large" });
    expect(runs).toEqual([]);
  });

  // Fault: a slow engine holds the request past the 5 s deadline.
  it("gives up at its deadline", async () => {
    const stuck: OfficeEngine = { run: () => new Promise(() => undefined), close: async () => undefined };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const thumbnail = createOfficeThumbnailer({ homePath: home, engine: stuck, timeoutMs: 30 });
    await expect(thumbnail("docs/contract.docx")).rejects.toMatchObject({ code: "unavailable" });
    warn.mockRestore();
  });

  it("releases a thumbnail request while its path lookup is still blocked", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const pathLookup = Promise.withResolvers<never>();
    const lookupStarted = Promise.withResolvers<void>();
    vi.spyOn(fs, "lstat").mockImplementationOnce(() => {
      lookupStarted.resolve();
      return pathLookup.promise;
    });
    const thumbnail = createOfficeThumbnailer({ homePath: home, engine });
    let outcome: unknown;
    const request = thumbnail("docs/contract.docx").then(
      (value) => { outcome = value; },
      (error: unknown) => { outcome = error; },
    );
    try {
      await lookupStarted.promise;
      await vi.advanceTimersByTimeAsync(5_001);
      expect(outcome).toMatchObject({ code: "unavailable" });
    } finally {
      pathLookup.reject(Object.assign(new Error("path removed during lookup"), { code: "ENOENT" }));
      await request;
    }
    expect(runs).toEqual([]);
  });

  it("charges path lookup time against the descriptor read budget", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const pathLookup = Promise.withResolvers<void>();
    const lookupStarted = Promise.withResolvers<void>();
    const descriptorRead = Promise.withResolvers<void>();
    const readStarted = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    const lstat = fs.lstat;
    const open = fs.open;
    vi.spyOn(fs, "lstat").mockImplementationOnce(async (...args) => {
      lookupStarted.resolve();
      await pathLookup.promise;
      return lstat(...args);
    });
    vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
      const handle = await open(...args);
      const close = handle.close.bind(handle);
      vi.spyOn(handle, "close").mockImplementationOnce(async () => {
        await close();
        closed.resolve();
      });
      const read = handle.read.bind(handle);
      vi.spyOn(handle, "read").mockImplementationOnce(async (...readArgs) => {
        readStarted.resolve();
        await descriptorRead.promise;
        return read(...readArgs);
      });
      return handle;
    });
    const thumbnail = createOfficeThumbnailer({ homePath: home, engine });
    let outcome: unknown;
    const request = thumbnail("docs/contract.docx").then(
      (value) => { outcome = value; },
      (error: unknown) => { outcome = error; },
    );
    try {
      await lookupStarted.promise;
      await vi.advanceTimersByTimeAsync(3_000);
      pathLookup.resolve();
      await readStarted.promise;
      await vi.advanceTimersByTimeAsync(2_001);
      expect(outcome).toMatchObject({ code: "unavailable" });
    } finally {
      descriptorRead.resolve();
      await Promise.all([request, closed.promise]);
    }
    expect(runs).toEqual([]);
  });

  it("refuses a same-length rewrite during the descriptor read", async () => {
    const path = join(home, "docs", "contract.docx");
    const content = await readFile(path);
    const open = fs.open;
    vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
      const handle = await open(...args);
      const read = handle.read.bind(handle);
      vi.spyOn(handle, "read").mockImplementationOnce(async (...readArgs) => {
        const result = await read(...readArgs);
        const changed = Buffer.from(content);
        changed[0] ^= 1;
        await writeFile(path, changed);
        await utimes(path, new Date(), new Date(Date.now() + 5_000));
        return result;
      });
      return handle;
    });
    const thumbnail = createOfficeThumbnailer({ homePath: home, engine });
    await expect(thumbnail("docs/contract.docx")).rejects.toMatchObject({ code: "unavailable" });
    expect(runs).toEqual([]);
  });

  // Fault: the cached path misses its budget (spec §10: cached < 20 ms).
  it("answers a cached thumbnail in under 20 ms (median of 5)", async () => {
    const thumbnail = createOfficeThumbnailer({ homePath: home, engine });
    await thumbnail("docs/contract.docx");
    const samples: number[] = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      await thumbnail("docs/contract.docx");
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    expect(samples[2]).toBeLessThan(20);
  });
});
