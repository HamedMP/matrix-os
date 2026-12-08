import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { batchRename, moveWithoutReplacing, recoverBatchRenames } from "../../packages/gateway/src/file-jobs/batch-rename.js";

const nodeOf = (path: string) => {
  const info = lstatSync(path, { bigint: true });
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
};

// Detects: a batch rename (or its rollback) replacing what another process created at a target
// name, or removing a file another process put at a source name while the batch was moving it.
describe("WS-9 B3 batch rename moves each entry with one no-replace rename", () => {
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
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("leaves a file that replaced the source alone: nothing is unlinked, nothing arrives at the target", async () => {
    const journalled = nodeOf(at("a.png"));
    // Sync (or an editor's save) swaps a new file in at the source name after the batch recorded it.
    writeFileSync(at("a.png.new"), "newer");
    renameSync(at("a.png.new"), at("a.png"));
    await expect(moveWithoutReplacing(at("a.png"), at("z.png"), journalled, home)).rejects.toMatchObject({ code: "conflict" });
    expect(readFileSync(at("a.png"), "utf8")).toBe("newer");
    expect(existsSync(at("z.png"))).toBe(false);
  });

  it("keeps the source's inode at the target and leaves no second name behind", async () => {
    const inode = statSync(at("a.png")).ino;
    await moveWithoutReplacing(at("a.png"), at("z.png"), nodeOf(at("a.png")), home);
    expect(statSync(at("z.png")).ino).toBe(inode);
    expect(statSync(at("z.png")).nlink).toBe(1);
    expect(existsSync(at("a.png"))).toBe(false);
  });

  it("never replaces an empty folder, a file or a symlink at the target, whatever is being moved", async () => {
    mkdirSync(at("empty"));
    const theirs = statSync(at("empty")).ino;
    await expect(moveWithoutReplacing(at("old"), at("empty"))).rejects.toMatchObject({ code: "conflict" });
    expect(statSync(at("empty")).ino).toBe(theirs);
    expect(readFileSync(at("old", "keep.txt"), "utf8")).toBe("mine");
    await expect(moveWithoutReplacing(at("link.png"), at("a.png"))).rejects.toMatchObject({ code: "conflict" });
    expect(lstatSync(at("link.png")).isSymbolicLink()).toBe(true);
    await expect(moveWithoutReplacing(at("a.png"), at("link.png"))).rejects.toMatchObject({ code: "conflict" });
    expect(readFileSync(at("a.png"), "utf8")).toBe("a");
  });

  it("renames a symlink as a symlink, and swaps folders keeping each folder's own inode", async () => {
    await batchRename(home, "shots", [{ from: "link.png", to: "alias.png" }]);
    expect(lstatSync(at("alias.png")).isSymbolicLink()).toBe(true);
    mkdirSync(at("other"));
    writeFileSync(at("other", "o.txt"), "other");
    const oldInode = statSync(at("old")).ino;
    expect(await batchRename(home, "shots", [{ from: "old", to: "other" }, { from: "other", to: "old" }])).toBe(2);
    expect(readFileSync(at("other", "keep.txt"), "utf8")).toBe("mine");
    expect(readFileSync(at("old", "o.txt"), "utf8")).toBe("other");
    expect(statSync(at("other")).ino).toBe(oldInode);
    expect(readdirSync(at()).sort()).toEqual(["a.png", "alias.png", "old", "other"]);
  });

  it("a rollback takes back only the file the batch moved, not one that replaced it at the target", async () => {
    // The process dies while committing the second file: the first is at its target, the others are staged.
    let calls = 0;
    const crashing = { rename: async (from: string, to: string, expected?: string) => {
      calls += 1;
      if (calls === 5) return new Promise<void>(() => undefined);
      return moveWithoutReplacing(from, to, expected, home);
    } };
    writeFileSync(at("b.png"), "b");
    writeFileSync(at("c.png"), "c");
    void batchRename(home, "shots", [{ from: "a.png", to: "x.png" }, { from: "b.png", to: "y.png" }, { from: "c.png", to: "w.png" }], crashing);
    await vi.waitFor(() => expect(calls).toBe(5), { timeout: 15_000, interval: 50 });
    // While the gateway is down, another writer replaces x.png.
    writeFileSync(at("theirs.tmp"), "theirs");
    renameSync(at("theirs.tmp"), at("x.png"));
    expect(await recoverBatchRenames(home)).toBe(true);
    expect(readFileSync(at("x.png"), "utf8")).toBe("theirs");
    expect(readFileSync(at("b.png"), "utf8")).toBe("b");
    expect(readFileSync(at("c.png"), "utf8")).toBe("c");
    expect(readdirSync(at()).filter((name) => name.startsWith(".rename-"))).toEqual([]);
  });
});
