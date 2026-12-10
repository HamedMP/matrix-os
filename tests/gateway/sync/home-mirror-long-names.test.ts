import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHomeMirror } from "../../../packages/gateway/src/sync/home-mirror.js";
import { createPeerRegistry } from "../../../packages/gateway/src/sync/ws-events.js";
import { createFakeManifestDb, createFakeR2 } from "./fixtures/home-mirror-storage.js";

const hash = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;

// A peer download is staged beside its target before it is moved into place.
// The staging name must not grow with the target's, so a long but valid file
// name (up to 255 bytes) still downloads.
describe("home mirror downloads of files with long names", () => {
  const roots: string[] = [];
  const mirrors: ReturnType<typeof createHomeMirror>[] = [];
  afterEach(async () => {
    await Promise.all(mirrors.splice(0).map(mirror => mirror.stop()));
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  it("downloads a 220-character file name through a short staging file", async () => {
    const name = `${"n".repeat(217)}.md`;
    const root = await mkdtemp(join(tmpdir(), "mirror-long-name-")); roots.push(root);
    const otherRoot = await mkdtemp(join(tmpdir(), "mirror-long-name-peer-")); roots.push(otherRoot);
    const r2 = createFakeR2(); const db = createFakeManifestDb(); const registry = createPeerRegistry();
    const make = (homeRoot: string, peerId: string, subscribe = false) => {
      const mirror = createHomeMirror({ homeRoot, peerId, userId: "synthetic-owner", r2, manifestDb: db, ...(subscribe ? { peerRegistry: registry } : {}), watchLocalChanges: false, logger: { info: () => {}, error: () => {} } });
      mirrors.push(mirror); return mirror;
    };
    const active = make(root, "active-owner", true); await active.start();
    const other = make(otherRoot, "laptop"); await other.start();
    await mkdir(join(otherRoot, "notes"));
    await writeFile(join(otherRoot, "notes", name), "from laptop");
    await other.pushLocalFile(`notes/${name}`);

    registry.broadcastChange("synthetic-owner", "laptop", { type: "sync:change", peerId: "laptop", files: [{ path: `notes/${name}`, hash: hash("from laptop"), size: 11, action: "update" }] });

    await expect.poll(async () => {
      try { return await readFile(join(root, "notes", name), "utf8"); }
      catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    }, { timeout: 3_000 }).toBe("from laptop");
    expect(await readdir(join(root, "notes"))).toEqual([name]);
  });
});
