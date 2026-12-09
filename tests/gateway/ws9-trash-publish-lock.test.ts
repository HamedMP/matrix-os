import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ownerFileLockLocation } from "../../packages/contracts/src/owner-file-lock";

/**
 * D46 (`8849929d38`): Move to Trash and Restore publish under the owner file's
 * cross-process lock, the one the sync daemon takes, so sync cannot replace the
 * source after the final check or create the destination before the restore move.
 * A lost or busy lock publishes nothing and keeps the Undo entry.
 */
const lock = vi.hoisted(() => ({ steal: false, paths: [] as string[] }));
vi.mock("../../packages/gateway/src/owner-file-mutations", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/gateway/src/owner-file-mutations")>();
  return {
    ...original,
    withOwnerFilePublishLock: ((homePath, absolutePath, operation, options) =>
      original.withOwnerFilePublishLock(homePath, absolutePath, async (handle) => {
        lock.paths.push(absolutePath);
        if (lock.steal) {
          const { lockPath } = await ownerFileLockLocation(homePath, absolutePath);
          await writeFile(lockPath, JSON.stringify({ pid: process.ppid, token: "sync-daemon", at: Date.now() }));
        }
        return operation(handle);
      }, options)) as typeof original.withOwnerFilePublishLock,
  };
});

const { fileDelete, trashList, trashRestore } = await import("../../packages/gateway/src/trash.js");
const { withOwnerFileMutation } = await import("../../packages/gateway/src/owner-file-mutations.js");

let home: string;
beforeEach(() => {
  lock.steal = false;
  lock.paths = [];
  home = mkdtempSync(join(tmpdir(), "ws9-trash-lock-"));
  mkdirSync(join(home, "notes"));
  writeFileSync(join(home, "notes", "plan.md"), "plan");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("Move to Trash under the owner file lock (D46)", () => {
  it("takes the source's publish lock for an ordinary move", async () => {
    const result = await fileDelete(home, "notes/plan.md", { withUndo: true });

    expect(result.ok).toBe(true);
    expect(lock.paths).toEqual([join(home, "notes", "plan.md")]);
  });

  it("moves nothing when sync takes the lock over before the rename", async () => {
    lock.steal = true;

    const result = await fileDelete(home, "notes/plan.md", { withUndo: true });

    expect(result).toMatchObject({ ok: false, status: 503 });
    expect(readFileSync(join(home, "notes", "plan.md"), "utf8")).toBe("plan");
    expect((await trashList(home)).entries).toEqual([]);
  });

  it("works for Brain's call inside the owner mutation queue without re-locking", async () => {
    const result = await withOwnerFileMutation(home, () => fileDelete(home, "notes/plan.md", { withUndo: true }));

    expect(result.ok).toBe(true);
    expect(existsSync(join(home, "notes", "plan.md"))).toBe(false);
  });
});

describe("Restore under the destination's owner file lock (D46)", () => {
  it("locks the original location around the final check and move", async () => {
    const trashed = await fileDelete(home, "notes/plan.md", { withUndo: true });
    lock.paths = [];

    const restored = await trashRestore(home, trashed.trashPath!, trashed.entryId);

    expect(restored).toEqual({ ok: true, restoredTo: "notes/plan.md" });
    expect(lock.paths).toEqual([join(home, "notes", "plan.md")]);
  });

  it("restores nothing and keeps the Undo entry when sync takes the lock over", async () => {
    const trashed = await fileDelete(home, "notes/plan.md", { withUndo: true });
    lock.steal = true;

    const restored = await trashRestore(home, trashed.trashPath!, trashed.entryId);

    expect(restored).toMatchObject({ ok: false, status: 503 });
    expect(existsSync(join(home, "notes", "plan.md"))).toBe(false);
    expect((await trashList(home)).entries).toMatchObject([{ trashPath: trashed.trashPath, entryId: trashed.entryId }]);

    // Sync finishes and releases the lock; the same Undo entry then restores.
    lock.steal = false;
    rmSync((await ownerFileLockLocation(home, join(home, "notes", "plan.md"))).lockPath, { force: true });
    expect(await trashRestore(home, trashed.trashPath!, trashed.entryId)).toEqual({ ok: true, restoredTo: "notes/plan.md" });
    expect(readFileSync(join(home, "notes", "plan.md"), "utf8")).toBe("plan");
  });

  it("keeps the Undo entry when sync has created the destination", async () => {
    const trashed = await fileDelete(home, "notes/plan.md", { withUndo: true });
    writeFileSync(join(home, "notes", "plan.md"), "from sync");

    const restored = await trashRestore(home, trashed.trashPath!, trashed.entryId);

    expect(restored).toMatchObject({ ok: false, status: 409 });
    expect(readFileSync(join(home, "notes", "plan.md"), "utf8")).toBe("from sync");
    expect((await trashList(home)).entries).toMatchObject([{ trashPath: trashed.trashPath, entryId: trashed.entryId }]);
  });
});
