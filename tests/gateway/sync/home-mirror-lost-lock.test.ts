import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownerFileLockLocation } from "../../../packages/contracts/src/owner-file-lock";
import { createHomeMirror } from "../../../packages/gateway/src/sync/home-mirror.js";
import { createPeerRegistry } from "../../../packages/gateway/src/sync/ws-events.js";
import { createFakeManifestDb, createFakeR2 } from "./fixtures/home-mirror-storage.js";

// A peer download or delete that holds the owner file lock must not touch
// the file once another writer has taken that lock over: that writer may
// already have saved the file, and the mirror's check no longer protects it.
const steal = vi.hoisted(() => ({ enabled: false }));
vi.mock("../../../packages/gateway/src/owner-file-mutations", async importOriginal => {
  const original = await importOriginal<typeof import("../../../packages/gateway/src/owner-file-mutations")>();
  return {
    ...original,
    withOwnerFilePublishLock: ((homePath, absolutePath, operation, options) =>
      original.withOwnerFilePublishLock(homePath, absolutePath, async lock => {
        if (steal.enabled) {
          const { lockPath } = await ownerFileLockLocation(homePath, absolutePath);
          await writeFile(lockPath, JSON.stringify({ pid: process.ppid, token: "another-writer", at: Date.now() }));
        }
        return operation(lock);
      }, options)) as typeof original.withOwnerFilePublishLock,
  };
});

const hash = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;

describe("home mirror writes that lose the owner file lock", () => {
  const roots: string[] = [];
  const mirrors: ReturnType<typeof createHomeMirror>[] = [];
  afterEach(async () => {
    steal.enabled = false;
    await Promise.all(mirrors.splice(0).map(mirror => mirror.stop()));
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  async function setup() {
    const root = await mkdtemp(join(tmpdir(), "mirror-lost-lock-")); roots.push(root);
    const otherRoot = await mkdtemp(join(tmpdir(), "mirror-lost-lock-peer-")); roots.push(otherRoot);
    const r2 = createFakeR2(); const db = createFakeManifestDb(); const registry = createPeerRegistry();
    const errors: string[] = [];
    const make = (homeRoot: string, peerId: string, subscribe = false) => {
      const mirror = createHomeMirror({
        homeRoot, peerId, userId: "synthetic-owner", r2, manifestDb: db,
        ...(subscribe ? { peerRegistry: registry } : {}), watchLocalChanges: false,
        logger: { info: () => {}, error: (...args: unknown[]) => { if (subscribe) errors.push(args.map(String).join(" ")); } },
      });
      mirrors.push(mirror); return mirror;
    };
    await writeFile(join(root, "report.docx"), "base");
    const active = make(root, "active-owner", true); await active.start();
    const other = make(otherRoot, "laptop"); await other.start();
    return { root, otherRoot, registry, other, errors };
  }

  it("does not install a peer download", async () => {
    const { root, otherRoot, registry, other, errors } = await setup();
    await writeFile(join(otherRoot, "report.docx"), "from laptop");
    await other.pushLocalFile("report.docx");
    steal.enabled = true;

    registry.broadcastChange("synthetic-owner", "laptop", { type: "sync:change", peerId: "laptop", files: [{ path: "report.docx", hash: hash("from laptop"), size: 11, action: "update" }] });

    await expect.poll(() => errors.some(line => line.includes("report.docx")), { timeout: 3_000 }).toBe(true);
    expect(await readFile(join(root, "report.docx"), "utf8")).toBe("base");
    expect((await readdir(root)).filter(name => name.endsWith(".tmp"))).toEqual([]);
  });

  it("does not apply a peer delete", async () => {
    const { root, registry, errors } = await setup();
    steal.enabled = true;

    registry.broadcastChange("synthetic-owner", "laptop", { type: "sync:change", peerId: "laptop", files: [{ path: "report.docx", hash: hash("base"), size: 4, action: "delete" }] });

    await expect.poll(() => errors.some(line => line.includes("report.docx")), { timeout: 3_000 }).toBe(true);
    expect(await readFile(join(root, "report.docx"), "utf8")).toBe("base");
  });
});
