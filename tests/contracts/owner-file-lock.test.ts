import { spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  OWNER_FILE_LOCK_DIR,
  OwnerFileLockBusyError,
  OwnerFileLockLostError,
  ownerFileLockLocation,
  sweepStaleOwnerFileLocks,
  withOwnerFileLock,
} from "../../packages/contracts/src/owner-file-lock";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "owner-file-lock-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The pid of a process that has already exited. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  return Number(child.stdout);
}

async function plantLock(target: string, pid: number, ageMs = 0): Promise<string> {
  const { lockPath, lockDir } = await ownerFileLockLocation(root, target);
  await mkdir(lockDir, { recursive: true });
  await writeFile(lockPath, JSON.stringify({ pid, token: "planted", at: Date.now() - ageMs }), { mode: 0o600 });
  if (ageMs > 0) {
    const then = new Date(Date.now() - ageMs);
    await utimes(lockPath, then, then);
  }
  return lockPath;
}

async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

describe("withOwnerFileLock", () => {
  it("holds an owner-only lock file under the home's lock directory and removes it afterwards", async () => {
    const target = join(root, "docs", "a.txt");
    const { lockPath, lockDir } = await ownerFileLockLocation(root, target);
    expect(lockDir.endsWith(OWNER_FILE_LOCK_DIR)).toBe(true);
    const seen = await withOwnerFileLock(root, target, async () => {
      const info = await stat(lockPath);
      return info.mode & 0o777;
    });
    expect(seen).toBe(0o600);
    expect(await exists(lockPath)).toBe(false);
  });

  it("releases the lock when the operation throws", async () => {
    const target = join(root, "a.txt");
    const failure = new Error("boom");
    await expect(withOwnerFileLock(root, target, async () => { throw failure; })).rejects.toBe(failure);
    expect(await exists((await ownerFileLockLocation(root, target)).lockPath)).toBe(false);
  });

  it("makes a second holder of the same path wait for the first", async () => {
    const target = join(root, "a.txt");
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>(resolve => { releaseFirst = resolve; });
    let firstEntered!: () => void;
    const entered = new Promise<void>(resolve => { firstEntered = resolve; });
    const first = withOwnerFileLock(root, target, async () => {
      order.push("first:start");
      firstEntered();
      await firstHeld;
      order.push("first:end");
    });
    await entered;
    const second = withOwnerFileLock(root, target, async () => { order.push("second"); });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(order).toEqual(["first:start"]);
    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(["first:start", "first:end", "second"]);
  });

  it("does not serialise different paths", async () => {
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>(resolve => { releaseFirst = resolve; });
    const first = withOwnerFileLock(root, join(root, "a.txt"), () => firstHeld);
    await withOwnerFileLock(root, join(root, "b.txt"), async () => undefined, { timeoutMs: 200 });
    releaseFirst();
    await first;
  });

  it("gives the same lock to a path reached through a linked root", async () => {
    const real = join(root, "real");
    await mkdir(join(real, "docs"), { recursive: true });
    const linked = join(root, "linked");
    await symlink(real, linked);
    const viaReal = await ownerFileLockLocation(real, join(real, "docs", "a.txt"));
    const viaLink = await ownerFileLockLocation(linked, join(linked, "docs", "a.txt"));
    expect(viaLink.lockPath).toBe(viaReal.lockPath);
  });

  it("times out with a busy error while a live holder keeps the lock, and never runs the operation", async () => {
    const target = join(root, "a.txt");
    const lockPath = await plantLock(target, process.ppid);
    let ran = false;
    const started = Date.now();
    await expect(withOwnerFileLock(root, target, async () => { ran = true; }, { timeoutMs: 150 }))
      .rejects.toBeInstanceOf(OwnerFileLockBusyError);
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
    expect(ran).toBe(false);
    expect(await exists(lockPath)).toBe(true);
  });

  it("reclaims a lock whose owner process has died", async () => {
    const target = join(root, "a.txt");
    await plantLock(target, deadPid());
    expect(await withOwnerFileLock(root, target, async () => "ran", { timeoutMs: 500 })).toBe("ran");
  });

  it("never reclaims a lock whose owner process is alive, however old it is", async () => {
    const target = join(root, "a.txt");
    // Another live process: the test runner's parent.
    const lockPath = await plantLock(target, process.ppid, 60_000);
    let ran = false;
    await expect(withOwnerFileLock(root, target, async () => { ran = true; }, { timeoutMs: 150, staleMs: 30_000 }))
      .rejects.toBeInstanceOf(OwnerFileLockBusyError);
    expect(ran).toBe(false);
    expect(await exists(lockPath)).toBe(true);
  });

  // Fault: a release that failed once left a lock this live process no longer uses, and every later save timed out.
  it("reclaims a lock this process left behind after a failed release", async () => {
    const target = join(root, "a.txt");
    await plantLock(target, process.pid);
    await expect(withOwnerFileLock(root, target, async () => "ran", { timeoutMs: 150, staleMs: 30_000 })).resolves.toBe("ran");
  });

  it("keeps a lock this process is still holding", async () => {
    const target = join(root, "a.txt");
    let inner: unknown = null;
    await withOwnerFileLock(root, target, async () => {
      inner = await withOwnerFileLock(root, target, async () => "nested", { timeoutMs: 150, staleMs: 30_000 }).catch((error: unknown) => error);
    }, { timeoutMs: 1_000, staleMs: 30_000 });
    expect(inner).toBeInstanceOf(OwnerFileLockBusyError);
  });

  it("reclaims an unreadable lock only once it is older than the stale age", async () => {
    const target = join(root, "a.txt");
    const { lockPath, lockDir } = await ownerFileLockLocation(root, target);
    await mkdir(lockDir, { recursive: true });
    await writeFile(lockPath, "{\"pid\":", { mode: 0o600 });
    await expect(withOwnerFileLock(root, target, async () => "ran", { timeoutMs: 100, staleMs: 30_000 }))
      .rejects.toBeInstanceOf(OwnerFileLockBusyError);
    const old = new Date(Date.now() - 60_000);
    await utimes(lockPath, old, old);
    expect(await withOwnerFileLock(root, target, async () => "ran", { timeoutMs: 500, staleMs: 30_000 })).toBe("ran");
  });

  it("tells the holder it still owns the lock", async () => {
    const target = join(root, "a.txt");
    const held = await withOwnerFileLock(root, target, async lock => {
      await lock.assertHeld();
      return lock.stillHeld();
    });
    expect(held).toBe(true);
  });

  it("tells a holder whose lock was taken over that it no longer owns it, and leaves the new lock alone", async () => {
    const target = join(root, "a.txt");
    const { lockPath } = await ownerFileLockLocation(root, target);
    const taken = JSON.stringify({ pid: process.ppid, token: "someone-else", at: Date.now() });
    let published = false;
    await expect(withOwnerFileLock(root, target, async lock => {
      await writeFile(lockPath, taken);
      expect(await lock.stillHeld()).toBe(false);
      await lock.assertHeld();
      published = true;
    })).rejects.toBeInstanceOf(OwnerFileLockLostError);
    expect(published).toBe(false);
    expect(await readFile(lockPath, "utf8")).toBe(taken);
  });

  it("answers a lost lock with the retryable busy error", () => {
    expect(new OwnerFileLockLostError()).toBeInstanceOf(OwnerFileLockBusyError);
  });

  it("refuses a lock directory that is a symlink", async () => {
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere);
    const home = join(root, "home");
    await mkdir(join(home, ".cache"), { recursive: true });
    await symlink(elsewhere, join(home, OWNER_FILE_LOCK_DIR));
    await expect(withOwnerFileLock(home, join(home, "a.txt"), async () => undefined)).rejects.toThrow(/lock directory/);
    expect(await readdir(elsewhere)).toEqual([]);
  });
});

describe("sweepStaleOwnerFileLocks", () => {
  it("removes dead and expired unreadable locks, keeps live ones however old and skips symlinks", async () => {
    const dead = await plantLock(join(root, "dead.txt"), deadPid());
    const live = await plantLock(join(root, "live.txt"), process.ppid);
    const oldLive = await plantLock(join(root, "old-live.txt"), process.ppid, 120_000);
    const { lockDir, lockPath: expired } = await ownerFileLockLocation(root, join(root, "old.txt"));
    await writeFile(expired, "not json", { mode: 0o600 });
    const long = new Date(Date.now() - 120_000);
    await utimes(expired, long, long);
    const decoy = join(root, "decoy");
    await writeFile(decoy, "keep");
    const old = new Date(Date.now() - 120_000);
    await utimes(decoy, old, old);
    await symlink(decoy, join(lockDir, `${"f".repeat(64)}.lock`));

    const removed = await sweepStaleOwnerFileLocks(root, { staleMs: 30_000 });

    expect(removed).toBe(2);
    expect(await exists(dead)).toBe(false);
    expect(await exists(expired)).toBe(false);
    expect(await exists(live)).toBe(true);
    expect(await exists(oldLive)).toBe(true);
    expect(await exists(join(lockDir, `${"f".repeat(64)}.lock`))).toBe(true);
    expect(await exists(decoy)).toBe(true);
  });

  it("answers zero when no lock directory exists", async () => {
    expect(await sweepStaleOwnerFileLocks(root)).toBe(0);
  });
});
