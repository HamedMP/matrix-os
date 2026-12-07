/**
 * Saving a file opened from this computer into Matrix before it opens: the
 * copy's name, create-only writes that never overwrite, and the import that
 * checks the file first and falls back to the in-memory open when the copy
 * cannot be written.
 */
import { describe, expect, it, vi } from "vitest";
import {
  LOCAL_COPY_FOLDER,
  MAX_LOCAL_COPY_ATTEMPTS,
  importLocalFile,
  localCopyName,
  numberedName,
  saveLocalCopy,
  type ImportLocalFileSteps,
  type LocalCopyFiles,
  type OpenPathResult,
} from "../../../home/apps/_shared/office-ui";

function bridgeError(code: string): Error {
  return Object.assign(new Error(`bridge ${code}`), { name: "BridgeFileError", code });
}

/** Create-only fake of `files.write`: an existing path fails with `version_conflict`. */
function fakeFiles(existing: string[] = []) {
  const store = new Map<string, Uint8Array>(existing.map((path) => [path, new Uint8Array([9])]));
  const writes: Array<{ path: string; ifVersion: string | null; createParents?: boolean }> = [];
  let failWith: string | null = null;
  const files: LocalCopyFiles = {
    async write(path, bytes, options) {
      writes.push({ path, ifVersion: options.ifVersion, createParents: options.createParents });
      if (failWith !== null) throw bridgeError(failWith);
      if (options.ifVersion === null && store.has(path)) throw bridgeError("version_conflict");
      store.set(path, bytes);
      return { path };
    },
  };
  return {
    files,
    store,
    writes,
    fail(code: string) {
      failWith = code;
    },
  };
}

const BYTES = new Uint8Array([1, 2, 3]);

describe("localCopyName", () => {
  it("keeps a plain name and drops folders, control characters and NUL", () => {
    expect(localCopyName("Budget.xlsx")).toBe("Budget.xlsx");
    expect(localCopyName("C:\\Users\\rae\\Budget.xlsx")).toBe("Budget.xlsx");
    expect(localCopyName("../../etc/Budget.xlsx")).toBe("Budget.xlsx");
    expect(localCopyName("Bud\u0000get\u0007.csv")).toBe("Budget.csv");
  });

  it("names an empty, dot or dot-dot name Untitled with its extension", () => {
    expect(localCopyName("")).toBe("Untitled");
    expect(localCopyName(".")).toBe("Untitled");
    expect(localCopyName("..")).toBe("Untitled");
    expect(localCopyName("folder/")).toBe("Untitled");
  });

  it("shortens a long name but keeps its extension", () => {
    const name = localCopyName(`${"a".repeat(400)}.docx`);
    expect(name.length).toBeLessThanOrEqual(200);
    expect(name.endsWith(".docx")).toBe(true);
  });
});

describe("numberedName", () => {
  it("adds the number before the extension", () => {
    expect(numberedName("Budget.xlsx", 2)).toBe("Budget (2).xlsx");
    expect(numberedName("notes", 3)).toBe("notes (3)");
    expect(numberedName("archive.tar.csv", 2)).toBe("archive.tar (2).csv");
    expect(numberedName("Budget.xlsx", 1)).toBe("Budget.xlsx");
  });
});

describe("saveLocalCopy", () => {
  it("writes the original bytes create-only to Documents/<name>", async () => {
    const fake = fakeFiles();
    const result = await saveLocalCopy(fake.files, "Budget.xlsx", BYTES);
    expect(result).toEqual({ status: "saved", path: "Documents/Budget.xlsx" });
    expect(LOCAL_COPY_FOLDER).toBe("Documents");
    expect(fake.writes).toEqual([{ path: "Documents/Budget.xlsx", ifVersion: null, createParents: true }]);
    expect(fake.store.get("Documents/Budget.xlsx")).toBe(BYTES);
  });

  it("picks the next free numbered name instead of overwriting", async () => {
    const fake = fakeFiles(["Documents/Budget.xlsx", "Documents/Budget (2).xlsx"]);
    const result = await saveLocalCopy(fake.files, "Budget.xlsx", BYTES);
    expect(result).toEqual({ status: "saved", path: "Documents/Budget (3).xlsx" });
    expect(fake.writes.map((write) => write.path)).toEqual(["Documents/Budget.xlsx", "Documents/Budget (2).xlsx", "Documents/Budget (3).xlsx"]);
    expect(fake.store.get("Documents/Budget.xlsx")).toEqual(new Uint8Array([9]));
  });

  it("gives up after a bounded number of taken names", async () => {
    const taken = ["Documents/a.csv", ...Array.from({ length: 40 }, (_, index) => `Documents/a (${index + 2}).csv`)];
    const fake = fakeFiles(taken);
    const result = await saveLocalCopy(fake.files, "a.csv", BYTES);
    expect(result.status).toBe("failed");
    expect(fake.writes).toHaveLength(MAX_LOCAL_COPY_ATTEMPTS);
    for (const path of taken) expect(fake.store.get(path)).toEqual(new Uint8Array([9]));
  });

  it("stops at the first failure that is not a taken name", async () => {
    const fake = fakeFiles();
    fake.fail("forbidden");
    const result = await saveLocalCopy(fake.files, "Budget.xlsx", BYTES);
    expect(result).toMatchObject({ status: "failed" });
    expect(fake.writes).toHaveLength(1);
  });
});

function steps(overrides: Partial<ImportLocalFileSteps> = {}) {
  const calls: string[] = [];
  const toasts: Array<{ title: string; description?: string; tone?: string }> = [];
  const value: ImportLocalFileSteps = {
    claim: () => () => true,
    check: vi.fn(async () => undefined),
    openPath: vi.fn(async (path: string): Promise<OpenPathResult> => {
      calls.push(`path ${path}`);
      return "opened";
    }),
    openLocal: vi.fn(async (file: { name: string }) => void calls.push(`local ${file.name}`)),
    notify: (toast) => void toasts.push(toast),
    log: vi.fn(),
    ...overrides,
  };
  return { value, calls, toasts };
}

describe("importLocalFile", () => {
  it("saves a copy, opens it by its Matrix path and says where it went", async () => {
    const fake = fakeFiles();
    const run = steps();
    const outcome = await importLocalFile(fake.files, { name: "Budget.xlsx", bytes: BYTES }, run.value);
    expect(outcome).toBe("matrix");
    expect(run.calls).toEqual(["path Documents/Budget.xlsx"]);
    expect(run.toasts).toEqual([expect.objectContaining({ title: "Saved a copy to Documents/Budget.xlsx", tone: "success" })]);
  });

  it("writes nothing for a file the app cannot open, and lets the in-memory open report it", async () => {
    const fake = fakeFiles();
    const run = steps({ check: vi.fn(async () => Promise.reject(new Error("corrupt"))) });
    const outcome = await importLocalFile(fake.files, { name: "broken.xlsx", bytes: BYTES }, run.value);
    expect(outcome).toBe("refused");
    expect(fake.writes).toEqual([]);
    expect(run.calls).toEqual(["local broken.xlsx"]);
    expect(run.toasts).toEqual([]);
  });

  it("opens the file in memory with a generic notice when the copy cannot be written", async () => {
    const fake = fakeFiles();
    fake.fail("too_large");
    const run = steps();
    const outcome = await importLocalFile(fake.files, { name: "Budget.xlsx", bytes: BYTES }, run.value);
    expect(outcome).toBe("local");
    expect(run.calls).toEqual(["local Budget.xlsx"]);
    expect(run.toasts).toHaveLength(1);
    expect(run.toasts[0]).toMatchObject({ title: "The copy could not be saved to Matrix", tone: "warning" });
    expect(JSON.stringify(run.toasts)).not.toMatch(/too_large|bridge/);
    expect(run.value.log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: "too_large" }));
  });

  it("writes nothing and opens nothing when a newer action takes over during the check", async () => {
    const fake = fakeFiles();
    let live = true;
    const run = steps({
      claim: () => () => live,
      check: vi.fn(async () => {
        live = false;
      }),
    });
    const outcome = await importLocalFile(fake.files, { name: "Budget.xlsx", bytes: BYTES }, run.value);
    expect(outcome).toBe("superseded");
    expect(fake.writes).toEqual([]);
    expect(run.calls).toEqual([]);
  });

  it("keeps the copy but does not open it when a newer action takes over during the upload", async () => {
    const fake = fakeFiles();
    let live = true;
    const write = fake.files.write.bind(fake.files);
    fake.files.write = async (path, bytes, options) => {
      const result = await write(path, bytes, options);
      live = false;
      return result;
    };
    const run = steps({ claim: () => () => live });
    const outcome = await importLocalFile(fake.files, { name: "Budget.xlsx", bytes: BYTES }, run.value);
    expect(outcome).toBe("superseded");
    expect(fake.store.has("Documents/Budget.xlsx")).toBe(true);
    expect(run.calls).toEqual([]);
    expect(run.toasts.map((toast) => toast.title)).toEqual(["Saved a copy to Documents/Budget.xlsx"]);
  });

  it("does not fall back when a newer action takes over while the copy fails to upload", async () => {
    const fake = fakeFiles();
    let live = true;
    fake.files.write = async () => {
      live = false;
      throw bridgeError("unavailable");
    };
    const run = steps({ claim: () => () => live });
    expect(await importLocalFile(fake.files, { name: "Budget.xlsx", bytes: BYTES }, run.value)).toBe("superseded");
    expect(run.calls).toEqual([]);
  });

  it("opens the checked bytes in memory when the saved copy cannot be opened", async () => {
    const fake = fakeFiles();
    const run = steps({
      openPath: vi.fn(async (path: string): Promise<OpenPathResult> => {
        run.calls.push(`path ${path}`);
        return "failed";
      }),
    });
    const outcome = await importLocalFile(fake.files, { name: "Budget.xlsx", bytes: BYTES }, run.value);
    expect(outcome).toBe("local");
    expect(run.calls).toEqual(["path Documents/Budget.xlsx", "local Budget.xlsx"]);
    expect(run.value.openLocal).toHaveBeenCalledWith({ name: "Budget.xlsx", bytes: BYTES });
    expect(run.toasts.map((toast) => toast.tone)).toEqual(["success", "warning"]);
  });

  it.each([["kept"], ["superseded"]] as const)("never falls back over an open that answered %s", async (answer) => {
    const fake = fakeFiles();
    const run = steps({ openPath: vi.fn(async (): Promise<OpenPathResult> => answer) });
    expect(await importLocalFile(fake.files, { name: "Budget.xlsx", bytes: BYTES }, run.value)).toBe(answer);
    expect(run.value.openLocal).not.toHaveBeenCalled();
  });

  it("does not fall back over a newer action that started while the copy was being opened", async () => {
    const fake = fakeFiles();
    let live = true;
    const run = steps({
      claim: () => () => live,
      openPath: vi.fn(async (): Promise<OpenPathResult> => {
        live = false;
        return "failed";
      }),
    });
    expect(await importLocalFile(fake.files, { name: "Budget.xlsx", bytes: BYTES }, run.value)).toBe("superseded");
    expect(run.value.openLocal).not.toHaveBeenCalled();
  });
});
