import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Another process acts between two filesystem calls of a batch rename: each hook runs
// right before the real call, where a terminal or an agent could have run.
type Hook = (from: string, to: string) => void | Promise<void>;
const hooks: { rename: Hook | null; link: Hook | null } = { rename: null, link: null };

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      await hooks.rename?.(from, to);
      return actual.rename(from, to);
    },
    link: async (from: string, to: string) => {
      await hooks.link?.(from, to);
      return actual.link(from, to);
    },
  };
});

const { batchRename, recoverBatchRenames } = await import("../../packages/gateway/src/file-jobs/batch-rename.js");

// Detects: a batch rename (or its rollback) replacing a folder or file another process created
// at a target name after the batch checked that the name was free.
describe("WS-9 B3 batch rename never replaces a concurrently created destination", () => {
  let home: string;
  const at = (...parts: string[]) => join(home, "shots", ...parts);

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "ws9-noreplace-"));
    mkdirSync(at(), { recursive: true });
    mkdirSync(at("old"));
    writeFileSync(at("old", "keep.txt"), "mine");
    writeFileSync(at("a.png"), "a");
    symlinkSync("a.png", at("link.png"));
  });
  afterEach(() => {
    hooks.rename = null;
    hooks.link = null;
    rmSync(home, { recursive: true, force: true });
  });

  /** Their attempt to take `name`, made right before every filesystem call that targets it. */
  function interloper(name: string, create: (path: string) => void) {
    const state = { created: false };
    const attempt: Hook = (_from, to) => {
      if (state.created || to !== at(name)) return;
      try {
        create(to);
        state.created = true;
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    };
    hooks.rename = attempt;
    hooks.link = attempt;
    return state;
  }

  it("keeps an empty folder another process created at the target of a folder rename", async () => {
    const theirs = interloper("new", (path) => mkdirSync(path));
    const outcome = await batchRename(home, "shots", [{ from: "old", to: "new" }]).then(() => "renamed", (error: { code?: string }) => error.code);
    if (theirs.created) {
      // They got the name: their folder is still theirs (empty), and ours is back where it was.
      expect(outcome).toBe("conflict");
      expect(readdirSync(at("new"))).toEqual([]);
      expect(readFileSync(at("old", "keep.txt"), "utf8")).toBe("mine");
    } else {
      // The batch held the name first, so their mkdir failed and nothing of theirs existed to lose.
      expect(outcome).toBe("renamed");
      expect(readFileSync(at("new", "keep.txt"), "utf8")).toBe("mine");
    }
    expect(readdirSync(at()).filter((name) => name.startsWith(".rename-"))).toEqual([]);
  });

  it("keeps a file another process created at the target of a symlink rename", async () => {
    const theirs = interloper("alias.png", (path) => writeFileSync(path, "theirs", { flag: "wx" }));
    const outcome = await batchRename(home, "shots", [{ from: "link.png", to: "alias.png" }]).then(() => "renamed", (error: { code?: string }) => error.code);
    expect(theirs.created).toBe(true);
    expect(outcome).toBe("conflict");
    expect(readFileSync(at("alias.png"), "utf8")).toBe("theirs");
    expect(lstatSync(at("alias.png")).isSymbolicLink()).toBe(false);
    expect(lstatSync(at("link.png")).isSymbolicLink()).toBe(true);
  });

  it("refuses a file rename where the filesystem has no hard links, instead of check-then-rename", async () => {
    hooks.link = () => { throw Object.assign(new Error("no hard links here"), { code: "EPERM" }); };
    await expect(batchRename(home, "shots", [{ from: "a.png", to: "z.png" }])).rejects.toMatchObject({ code: "unavailable" });
    expect(readFileSync(at("a.png"), "utf8")).toBe("a");
    expect(existsSync(at("z.png"))).toBe(false);
    expect(readdirSync(at()).sort()).toEqual(["a.png", "link.png", "old"]);
  });

  it("renames and swaps folders, keeping each folder's own inode", async () => {
    mkdirSync(at("other"));
    writeFileSync(at("other", "o.txt"), "other");
    const oldInode = statSync(at("old")).ino;
    expect(await batchRename(home, "shots", [{ from: "old", to: "other" }, { from: "other", to: "old" }])).toBe(2);
    expect(readFileSync(at("other", "keep.txt"), "utf8")).toBe("mine");
    expect(readFileSync(at("old", "o.txt"), "utf8")).toBe("other");
    expect(statSync(at("other")).ino).toBe(oldInode);
    expect(readdirSync(at()).sort()).toEqual(["a.png", "link.png", "old", "other"]);
  });

  it("recovery after a crash mid-folder-rename leaves no reserved empty folder behind", async () => {
    // The process dies inside the rename that would move the staged folder onto its reserved target name.
    hooks.rename = (_from, to) => to === at("new") ? new Promise<void>(() => undefined) : undefined;
    void batchRename(home, "shots", [{ from: "old", to: "new" }]);
    await vi.waitFor(() => expect(existsSync(at("new"))).toBe(true), { timeout: 5_000 });
    hooks.rename = null;
    expect(await recoverBatchRenames(home)).toBe(true);
    expect(readdirSync(at()).sort()).toEqual(["a.png", "link.png", "old"]);
    expect(readFileSync(at("old", "keep.txt"), "utf8")).toBe("mine");
  });

  it("recovery leaves a folder alone when someone put a file into the reserved name", async () => {
    hooks.rename = (_from, to) => to === at("new") ? new Promise<void>(() => undefined) : undefined;
    void batchRename(home, "shots", [{ from: "old", to: "new" }]);
    await vi.waitFor(() => expect(existsSync(at("new"))).toBe(true), { timeout: 5_000 });
    hooks.rename = null;
    writeFileSync(at("new", "theirs.txt"), "theirs");
    expect(await recoverBatchRenames(home)).toBe(true);
    expect(readFileSync(at("new", "theirs.txt"), "utf8")).toBe("theirs");
    expect(readFileSync(at("old", "keep.txt"), "utf8")).toBe("mine");
  });
});
