import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerFileLockBusyError, ownerFileLockLocation } from "@matrix-os/contracts/owner-file-lock";
import { observeLocalFile, replaceIfUnchanged, unlinkIfUnchanged } from "../../src/daemon/local-replace.js";

// A sync replace or delete holding the owner file lock must not touch the
// file once another writer has taken that lock over: that writer may already
// have saved the file, and the daemon's check no longer protects it.
vi.mock("@matrix-os/contracts/owner-file-lock", async importOriginal => {
  const original = await importOriginal<typeof import("@matrix-os/contracts/owner-file-lock")>();
  return {
    ...original,
    withOwnerFileLock: ((lockRoot, targetPath, operation, options) =>
      original.withOwnerFileLock(lockRoot, targetPath, async lock => {
        const { lockPath } = await original.ownerFileLockLocation(lockRoot, targetPath);
        await writeFile(lockPath, JSON.stringify({ pid: process.ppid, token: "another-writer", at: Date.now() }));
        return operation(lock);
      }, options)) as typeof original.withOwnerFileLock,
  };
});

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "sync-lost-lock-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

describe("sync writes that lose the owner file lock", () => {
  it("does not move the downloaded copy over the file", async () => {
    const target = join(root, "report.docx");
    const staged = join(root, ".staged");
    await writeFile(target, "base");
    await writeFile(staged, "from laptop");
    const expected = await observeLocalFile(target);

    await expect(replaceIfUnchanged(root, target, staged, expected)).rejects.toBeInstanceOf(OwnerFileLockBusyError);

    expect(await readFile(target, "utf8")).toBe("base");
    expect(await exists(staged)).toBe(true);
    // The other writer's lock is left in place.
    expect(await exists((await ownerFileLockLocation(root, target)).lockPath)).toBe(true);
  });

  it("does not delete the file", async () => {
    const target = join(root, "report.docx");
    await writeFile(target, "base");
    const expected = await observeLocalFile(target);

    await expect(unlinkIfUnchanged(root, target, expected!)).rejects.toBeInstanceOf(OwnerFileLockBusyError);

    expect(await readFile(target, "utf8")).toBe("base");
  });
});
