import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appFileVersion, encodeAppFileBase64 } from "../../../packages/contracts/src/app-files";
import { ownerFileLockLocation } from "../../../packages/contracts/src/owner-file-lock";
import * as appFileIo from "../../../packages/gateway/src/app-files/io";
import { reconcileRemoteFileChange } from "../../../packages/sync-client/src/daemon/index";
import type { SyncState } from "../../../packages/sync-client/src/daemon/types";
import { createHarness, errorCode, type AppFileHarness } from "./helpers";

// The app file API and the sync daemon are separate processes writing the
// same owner files. These tests drive both real code paths against one home
// and pause one writer inside its check-then-replace step.

let harness: AppFileHarness | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  appFileIo.appFileIo.publishLockTimeoutMs = appFileIo.APP_FILE_PUBLISH_LOCK_TIMEOUT_MS;
  await harness?.cleanup();
  harness = null;
});

const sha256 = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const b64 = (text: string) => encodeAppFileBase64(new TextEncoder().encode(text));
async function versionOf(path: string): Promise<string> {
  const info = await stat(path, { bigint: true });
  return appFileVersion(info.size, info.mtimeNs);
}

function syncedState(path: string, content: string): SyncState {
  return {
    manifestVersion: 1,
    lastSyncAt: 0,
    files: { [path]: { hash: sha256(content), mtime: 0, size: Buffer.byteLength(content), lastSyncedHash: sha256(content) } },
  };
}

function syncDownload(home: string, state: SyncState, path: string, remote: string) {
  return reconcileRemoteFileChange(state, {
    syncRoot: home,
    localRel: path,
    remotePath: path,
    remoteHash: sha256(remote),
    remoteSize: Buffer.byteLength(remote),
    remotePeerId: "laptop",
    date: new Date("2026-11-30T12:00:00Z"),
    downloadRemote: async (targetPath) => {
      await mkdir(join(targetPath, ".."), { recursive: true });
      await writeFile(targetPath, remote);
    },
  });
}

describe("app file saves and sync downloads of the same file", () => {
  it("refuses the save when a synced copy lands after its first version check", async () => {
    harness = await createHarness();
    const home = harness.home;
    const target = join(home, "report.docx");
    await writeFile(target, "base");
    const base = await versionOf(target);
    const state = syncedState("report.docx", "base");
    const original = appFileIo.appFileIo.writeTemp;
    vi.spyOn(appFileIo.appFileIo, "writeTemp").mockImplementation(async (...args) => {
      await original(...args);
      // The sync daemon installs the laptop's copy while the save fills its temp file.
      const r = await syncDownload(home, state, "report.docx", "from laptop");
      expect(r.status).toBe("downloaded");
    });

    const response = await harness.post({ kind: "files.write", path: "report.docx", contentBase64: b64("from app"), ifVersion: base });

    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("version_conflict");
    expect(await readFile(target, "utf8")).toBe("from laptop");
  });

  it("makes a sync download that arrives between the save's check and its rename wait, then keep both copies", async () => {
    harness = await createHarness();
    const home = harness.home;
    const target = join(home, "report.docx");
    await writeFile(target, "base");
    const base = await versionOf(target);
    const state = syncedState("report.docx", "base");
    let sync: ReturnType<typeof syncDownload> | null = null;
    const original = appFileIo.appFileIo.rename;
    vi.spyOn(appFileIo.appFileIo, "rename").mockImplementation(async (from, to) => {
      // The save has re-checked the version and is about to publish.
      sync = syncDownload(home, state, "report.docx", "from laptop");
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(await readFile(target, "utf8")).toBe("base");
      return original(from, to);
    });

    const response = await harness.post({ kind: "files.write", path: "report.docx", contentBase64: b64("from app"), ifVersion: base });
    expect(response.status).toBe(200);
    const result = await sync!;

    expect(result.status).toBe("conflict-created");
    expect(await readFile(target, "utf8")).toBe("from app");
    expect(await readFile(join(home, result.conflictPath!), "utf8")).toBe("from laptop");
  });

  it("answers a retryable unavailable and leaves the file alone while another process holds the file lock", async () => {
    harness = await createHarness();
    const target = join(harness.home, "report.docx");
    await writeFile(target, "base");
    const base = await versionOf(target);
    const { lockDir, lockPath } = await ownerFileLockLocation(harness.home, target);
    await mkdir(lockDir, { recursive: true });
    await writeFile(lockPath, JSON.stringify({ pid: process.ppid, token: "sync", at: Date.now() }));
    appFileIo.appFileIo.publishLockTimeoutMs = 100;

    const response = await harness.post({ kind: "files.write", path: "report.docx", contentBase64: b64("from app"), ifVersion: base });

    expect(response.status).toBe(503);
    expect(await errorCode(response)).toBe("unavailable");
    expect(await readFile(target, "utf8")).toBe("base");
    expect((await readdir(harness.home)).filter(name => name.includes("matrix-app-file"))).toEqual([]);
  });

  it("refuses app access to the lock directory", async () => {
    harness = await createHarness();
    const response = await harness.post({ kind: "files.write", path: ".cache/matrix-file-locks/x.lock", contentBase64: b64("x"), ifVersion: null, createParents: true });
    expect(response.status).toBe(403);
  });
});
