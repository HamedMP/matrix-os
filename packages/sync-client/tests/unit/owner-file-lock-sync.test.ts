import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ownerFileLockLocation, withOwnerFileLock } from "@matrix-os/contracts/owner-file-lock";
import { reconcileRemoteDelete, reconcileRemoteFileChange } from "../../src/daemon/index.js";
import { ownerFileLockRoot } from "../../src/daemon/local-replace.js";
import type { SyncState } from "../../src/daemon/types.js";

// Another process (the gateway saving an app or office document) holds the
// owner file lock while it checks and replaces a file. A sync download or
// delete for the same file waits for it and then sees the new save.

function sha256(content: string): string {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

function syncedState(path: string, content: string): SyncState {
  return {
    manifestVersion: 1,
    lastSyncAt: 0,
    files: { [path]: { hash: sha256(content), mtime: 0, size: Buffer.byteLength(content), lastSyncedHash: sha256(content) } },
  };
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "sync-owner-lock-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Holds the file lock like a gateway save, replacing the file with `content` after `delayMs`. */
function gatewaySave(target: string, content: string, delayMs = 80): { held: Promise<void>; done: Promise<void> } {
  let entered!: () => void;
  const held = new Promise<void>(resolve => { entered = resolve; });
  const done = withOwnerFileLock(root, target, async () => {
    entered();
    await new Promise(resolve => setTimeout(resolve, delayMs));
    const temp = `${target}.app-save.tmp`;
    await writeFile(temp, content);
    await rename(temp, target);
  });
  return { held, done };
}

function remoteChange(state: SyncState, path: string, remote: string) {
  return reconcileRemoteFileChange(state, {
    syncRoot: root,
    localRel: path,
    remotePath: path,
    remoteHash: sha256(remote),
    remoteSize: Buffer.byteLength(remote),
    remotePeerId: "laptop",
    date: new Date("2026-11-30T12:00:00Z"),
    downloadRemote: async (targetPath) => { await writeFile(targetPath, remote); },
  });
}

describe("sync writes under the owner file lock", () => {
  it("waits for a save in progress and keeps both copies instead of overwriting it", async () => {
    const target = join(root, "report.docx");
    await writeFile(target, "base");
    const state = syncedState("report.docx", "base");
    const save = gatewaySave(target, "from app");
    await save.held;

    const result = await remoteChange(state, "report.docx", "from laptop");
    await save.done;

    expect(result.status).toBe("conflict-created");
    expect(await readFile(target, "utf8")).toBe("from app");
    expect(await readFile(join(root, result.conflictPath!), "utf8")).toBe("from laptop");
    expect(state.conflicts?.["report.docx"]).toMatchObject({ localHash: sha256("from app"), remoteHash: sha256("from laptop") });
    expect((await readdir(root)).filter(name => name.endsWith(".tmp"))).toEqual([]);
  });

  it("does not delete a file a save replaced while the delete waited", async () => {
    const target = join(root, "report.docx");
    await writeFile(target, "base");
    const state = syncedState("report.docx", "base");
    const save = gatewaySave(target, "from app");
    await save.held;

    const result = await reconcileRemoteDelete(state, {
      syncRoot: root,
      localRel: "report.docx",
      remotePath: "report.docx",
      remoteHash: sha256("base"),
      remotePeerId: "laptop",
    });
    await save.done;

    expect(result.status).toBe("delete-skipped-conflict");
    expect(await readFile(target, "utf8")).toBe("from app");
  });

  it("still installs an unchanged file once the lock is free, and leaves no lock behind", async () => {
    const target = join(root, "notes", "a.md");
    await mkdir(join(root, "notes"));
    await writeFile(target, "base");
    const state = syncedState("notes/a.md", "base");

    const result = await remoteChange(state, "notes/a.md", "from laptop");

    expect(result.status).toBe("downloaded");
    expect(await readFile(target, "utf8")).toBe("from laptop");
    expect(await readdir(join(root, "notes"))).toEqual(["a.md"]);
    const { lockDir } = await ownerFileLockLocation(root, target);
    expect(await readdir(lockDir)).toEqual([]);
  });

  it("recovers a lock left by a sync or gateway process that died", async () => {
    const target = join(root, "a.md");
    await writeFile(target, "base");
    const child = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
    const { lockDir, lockPath } = await ownerFileLockLocation(root, target);
    await mkdir(lockDir, { recursive: true });
    await writeFile(lockPath, JSON.stringify({ pid: Number(child.stdout), token: "dead", at: Date.now() }));

    const result = await remoteChange(syncedState("a.md", "base"), "a.md", "from laptop");

    expect(result.status).toBe("downloaded");
    expect(await readFile(target, "utf8")).toBe("from laptop");
  });
});

describe("ownerFileLockRoot", () => {
  it("shares the Matrix home's lock when the sync root is inside it", () => {
    expect(ownerFileLockRoot("/home/matrix/home", { MATRIX_HOME: "/home/matrix/home" })).toBe("/home/matrix/home");
    expect(ownerFileLockRoot("/home/matrix/home/projects", { MATRIX_HOME: "/home/matrix/home" })).toBe("/home/matrix/home");
  });

  it("uses the sync root elsewhere", () => {
    expect(ownerFileLockRoot("/Users/me/matrixos", { MATRIX_HOME: "/home/matrix/home" })).toBe("/Users/me/matrixos");
    expect(ownerFileLockRoot("/home/matrix/homework", { MATRIX_HOME: "/home/matrix/home" })).toBe("/home/matrix/homework");
    expect(ownerFileLockRoot("/Users/me/matrixos", {})).toBe("/Users/me/matrixos");
  });
});
