import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withOwnerFileLock } from "../../../packages/contracts/src/owner-file-lock";
import { createHomeMirror } from "../../../packages/gateway/src/sync/home-mirror.js";
import { createPeerRegistry } from "../../../packages/gateway/src/sync/ws-events.js";
import { createFakeManifestDb, createFakeR2 } from "./fixtures/home-mirror-storage.js";

const hash = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;

// An app or office save holds the owner file lock while it checks and
// replaces a file. A peer download for that file waits for it and then sees
// the save, instead of landing first and being overwritten by it.
describe("home mirror and app saves of the same file", () => {
  const roots: string[] = [];
  const mirrors: ReturnType<typeof createHomeMirror>[] = [];
  afterEach(async () => {
    await Promise.all(mirrors.splice(0).map(mirror => mirror.stop()));
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  async function setup() {
    const root = await mkdtemp(join(tmpdir(), "mirror-owner-lock-")); roots.push(root);
    const otherRoot = await mkdtemp(join(tmpdir(), "mirror-owner-lock-peer-")); roots.push(otherRoot);
    const r2 = createFakeR2(); const db = createFakeManifestDb(); const registry = createPeerRegistry();
    const make = (homeRoot: string, peerId: string, subscribe = false) => {
      const mirror = createHomeMirror({ homeRoot, peerId, userId: "synthetic-owner", r2, manifestDb: db, ...(subscribe ? { peerRegistry: registry } : {}), watchLocalChanges: false, logger: { info: () => {}, error: () => {} } });
      mirrors.push(mirror); return mirror;
    };
    await writeFile(join(root, "report.docx"), "base");
    const active = make(root, "active-owner", true); await active.start();
    const other = make(otherRoot, "laptop"); await other.start();
    return { root, otherRoot, registry, other };
  }

  /** Holds the lock like an app save and replaces the file once `release` is called. */
  function holdSave(root: string, content: string) {
    const target = join(root, "report.docx");
    let entered!: () => void; let release!: () => void;
    const held = new Promise<void>(resolve => { entered = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const done = withOwnerFileLock(root, target, async () => {
      entered();
      await released;
      await writeFile(`${target}.save`, content);
      await rename(`${target}.save`, target);
    });
    return { held, release, done };
  }

  it("keeps an app save made while a peer download waited, and preserves the peer copy", async () => {
    const { root, otherRoot, registry, other } = await setup();
    await writeFile(join(otherRoot, "report.docx"), "from laptop");
    await other.pushLocalFile("report.docx");
    const save = holdSave(root, "from app");
    await save.held;

    registry.broadcastChange("synthetic-owner", "laptop", { type: "sync:change", peerId: "laptop", files: [{ path: "report.docx", hash: hash("from laptop"), size: 11, action: "update" }] });
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(await readFile(join(root, "report.docx"), "utf8")).toBe("base");
    save.release();
    await save.done;

    await expect.poll(async () => {
      try { return JSON.parse(await readFile(join(root, ".matrix-home-mirror/state.json"), "utf8")).conflicts?.["report.docx"]?.artifact ?? null; }
      catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    }, { timeout: 3_000 }).not.toBeNull();
    expect(await readFile(join(root, "report.docx"), "utf8")).toBe("from app");
    const state = JSON.parse(await readFile(join(root, ".matrix-home-mirror/state.json"), "utf8"));
    expect(await readFile(join(root, ".matrix-home-mirror", state.conflicts["report.docx"].artifact), "utf8")).toBe("from laptop");
  });
});
