import { afterEach, describe, expect, it, vi } from "vitest";
import { cp, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHomeMirror } from "../../../packages/gateway/src/sync/home-mirror.js";
import { readManifest } from "../../../packages/gateway/src/sync/manifest.js";
import { ensureHome } from "../../../packages/kernel/src/boot.js";
import { createFakeR2, createFakeManifestDb } from "./fixtures/home-mirror-storage.js";

async function seedStarterPaths(root: string, paths: readonly string[]) {
  const starterHome = new URL("../../../home/", import.meta.url);
  for (const path of paths) {
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    await cp(new URL(path, starterHome), destination, { recursive: true });
  }
}

describe("home mirror restart preserves local boot state", () => {
  const roots: string[] = [];
  const mirrors: ReturnType<typeof createHomeMirror>[] = [];
  afterEach(async () => {
    for (const mirror of mirrors.splice(0)) await mirror.stop();
    vi.restoreAllMocks(); vi.useRealTimers();
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });
  async function fixture(path: string, original: string) {
    const root = await mkdtemp(join(tmpdir(), "matrix-mirror-restart-"));
    roots.push(root);
    await mkdir(join(root, "system"));
    await writeFile(join(root, path), original);
    const r2 = createFakeR2();
    const manifestDb = createFakeManifestDb();
    const make = (watchLocalChanges = false) => {
      const mirror = createHomeMirror({ r2, manifestDb, homeRoot: root,
        userId: "synthetic-owner", peerId: "synthetic-gateway", watchLocalChanges,
        logger: { info: () => {}, error: () => {} } });
      mirrors.push(mirror);
      return mirror;
    };
    const first = make();
    await first.start();
    await first.stop();
    return { root, make, r2, manifestDb };
  }
  it("does not replace an owner soul edited after its last persisted mirror snapshot", async () => {
    const { root, make } = await fixture("system/soul.md", "original soul");
    await writeFile(join(root, "system/soul.md"), "owner customized soul");
    ensureHome(root);
    expect(await readFile(join(root, "system/soul.md"), "utf8")).toBe("owner customized soul");
    await make().start();
    expect(await readFile(join(root, "system/soul.md"), "utf8")).toBe("owner customized soul");
  });
  it("does not roll back the version marker updated by actual boot", async () => {
    const { root, make } = await fixture(".matrix-version", "0.3.0\n");
    ensureHome(root);
    const version = await readFile(join(root, ".matrix-version"), "utf8");
    expect(version.trim()).toBe("0.4.0");
    await make().start();
    expect(await readFile(join(root, ".matrix-version"), "utf8")).toBe(version);
  });
  it("restores backed-up edits and deletions over fresh templates once", async () => {
    const path = "system/soul.md";
    const removed = "system/identity.md";
    const { root: sourceRoot, make: makeSource, r2, manifestDb } = await fixture(path, "backed-up owner soul");
    const source = makeSource();
    await source.start();
    await writeFile(join(sourceRoot, removed), "owner identity");
    await source.pushLocalFile(removed);
    await rm(join(sourceRoot, removed));
    await source.pushLocalDelete(removed);
    await source.stop();
    const target = await mkdtemp(join(tmpdir(), "matrix-paid-restore-"));
    roots.push(target);
    const root = join(target, "home");
    const marker = join(target, "paid-home-restored");
    await seedStarterPaths(root, [path, removed]);
    expect(await readFile(join(root, path), "utf8")).not.toBe("backed-up owner soul");
    expect(await readFile(join(root, removed), "utf8")).toContain("Identity");
    const make = () => {
      const mirror = createHomeMirror({ r2, manifestDb, homeRoot: root, paidBackupRestoreMarker: marker,
        userId: "synthetic-owner", peerId: "restored-gateway", watchLocalChanges: false,
        logger: { info: () => {}, error: () => {} } });
      mirrors.push(mirror);
      return mirror;
    };
    const restore = make();
    await restore.start();
    expect(await readFile(join(root, path), "utf8")).toBe("backed-up owner soul");
    await expect(readFile(join(root, removed))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(marker, "utf8")).toBe("");
    await restore.stop();

    await rm(join(root, ".matrix-home-mirror", "state.json"));
    await writeFile(join(root, path), "owner edit after restore");
    await make().start();
    expect(await readFile(join(root, path), "utf8")).toBe("owner edit after restore");
  });

  it.each(["fresh template", "interrupted restore"])("restores paths that changed type after %s", async (state) => {
    const directory = "apps/calculator";
    const oldChild = directory + "/prior.txt";
    const file = "system/profile.md";
    const newChild = file + "/owner.txt";
    const { root: sourceRoot, make, r2, manifestDb } = await fixture("system/soul.md", "owner soul");
    const source = make();
    await source.start();
    await mkdir(join(sourceRoot, directory), { recursive: true });
    await writeFile(join(sourceRoot, oldChild), "old child");
    await source.pushLocalFile(oldChild);
    await rm(join(sourceRoot, oldChild));
    await source.pushLocalDelete(oldChild);
    await rm(join(sourceRoot, directory), { recursive: true });
    await writeFile(join(sourceRoot, directory), "owner replaced the app folder");
    await source.pushLocalFile(directory);
    await writeFile(join(sourceRoot, file), "old profile");
    await source.pushLocalFile(file);
    await rm(join(sourceRoot, file));
    await source.pushLocalDelete(file);
    await mkdir(join(sourceRoot, file));
    await writeFile(join(sourceRoot, newChild), "owner replaced the profile file");
    await source.pushLocalFile(newChild);
    await source.stop();

    const target = await mkdtemp(join(tmpdir(), "matrix-paid-restore-types-"));
    roots.push(target);
    const root = join(target, "home");
    const marker = join(target, "restored");
    await seedStarterPaths(root, [directory, file]);
    expect((await stat(join(root, directory))).isDirectory()).toBe(true);
    expect((await stat(join(root, file))).isFile()).toBe(true);
    if (state === "interrupted restore") {
      await rm(join(root, file));
      await mkdir(join(root, file));
      await writeFile(join(root, newChild), "owner replaced the profile file");
    }
    const restoring = createHomeMirror({ r2, manifestDb, homeRoot: root, paidBackupRestoreMarker: marker,
      userId: "synthetic-owner", peerId: "restored-gateway", watchLocalChanges: false,
      logger: { info: () => {}, error: () => {} } });
    mirrors.push(restoring);
    await restoring.start();
    expect(await readFile(join(root, directory), "utf8")).toBe("owner replaced the app folder");
    expect(await readFile(join(root, newChild), "utf8")).toBe("owner replaced the profile file");
    expect(await readFile(marker, "utf8")).toBe("");
  });
  it("flushes an immediate owner edit on graceful stop before the watcher debounce", async () => {
    const { root, make } = await fixture("system/soul.md", "original soul");
    const active = make();
    await active.start();
    await writeFile(join(root, "system/soul.md"), "last moment owner edit");
    await active.stop();
    await make().start();
    expect(await readFile(join(root, "system/soul.md"), "utf8")).toBe("last moment owner edit");
  });
  it("flushes an immediate known-baseline unlink before the watcher debounce", async () => {
    const { root, make, r2, manifestDb } = await fixture("system/soul.md", "owner soul");
    const active = make(true); await active.start();
    await rm(join(root, "system/soul.md")); await active.stop();
    const remote = await readManifest({ r2, db: manifestDb }, "synthetic-owner");
    expect(remote.manifest.files["system/soul.md"].deleted).toBe(true);
    await make().start();
    await expect(readFile(join(root, "system/soul.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("does not tombstone an owner file recreated while the final deletion lock is pending", async () => {
    const { root, make, manifestDb, r2 } = await fixture("system/soul.md", "prior soul");
    const active = make(); await active.start(); await rm(join(root, "system/soul.md"));
    let release!: () => void; let arrived!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { arrived = resolve; });
    const lock = manifestDb.withAdvisoryLock.bind(manifestDb); let paused = false;
    vi.spyOn(manifestDb, "withAdvisoryLock").mockImplementation(async (scope, callback) => {
      if (!paused) { paused = true; arrived(); await pending; } return lock(scope, callback);
    });
    const stopping = active.stop(); await entered;
    await writeFile(join(root, "system/soul.md"), "recreated owner soul"); release(); await stopping;
    const remote = await readManifest({ r2, db: manifestDb }, "synthetic-owner");
    expect(remote.manifest.files["system/soul.md"].deleted).not.toBe(true);
    await make().start();
    expect(await readFile(join(root, "system/soul.md"), "utf8")).toBe("recreated owner soul");
  });
  it("does not infer deletion from an absent path with an unknown baseline", async () => {
    const { root, make, r2, manifestDb } = await fixture("system/soul.md", "remote owner soul");
    await rm(join(root, ".matrix-home-mirror/state.json"));
    await rm(join(root, "system/soul.md")); await make().start();
    expect(await readFile(join(root, "system/soul.md"), "utf8")).toBe("remote owner soul");
    const remote = await readManifest({ r2, db: manifestDb }, "synthetic-owner");
    expect(remote.manifest.files["system/soul.md"].deleted).not.toBe(true);
  });
  it("pulls a remote-only edit when the local file still matches its durable baseline", async () => {
    const { root, make, r2, manifestDb } = await fixture("system/soul.md", "original soul");
    const otherRoot = await mkdtemp(join(tmpdir(), "matrix-other-peer-")); roots.push(otherRoot);
    const other = createHomeMirror({ r2, manifestDb, homeRoot: otherRoot,
      userId: "synthetic-owner", peerId: "other", watchLocalChanges: false,
      logger: { info: () => {}, error: () => {} } }); mirrors.push(other);
    await other.start();
    await writeFile(join(otherRoot, "system/soul.md"), "remote edit");
    await other.pushLocalFile("system/soul.md"); await other.stop();
    await make().start();
    expect(await readFile(join(root, "system/soul.md"), "utf8")).toBe("remote edit");
  });
  it("preserves both originals on divergent edits without publishing over the remote", async () => {
    const { root, make, r2, manifestDb } = await fixture("system/soul.md", "original soul");
    const otherRoot = await mkdtemp(join(tmpdir(), "matrix-other-peer-")); roots.push(otherRoot);
    const other = createHomeMirror({ r2, manifestDb, homeRoot: otherRoot,
      userId: "synthetic-owner", peerId: "other", watchLocalChanges: false,
      logger: { info: () => {}, error: () => {} } }); mirrors.push(other);
    await other.start();
    await writeFile(join(otherRoot, "system/soul.md"), "remote divergent edit");
    await other.pushLocalFile("system/soul.md"); await other.stop();
    await writeFile(join(root, "system/soul.md"), "local divergent edit");
    await make().start();
    expect(await readFile(join(root, "system/soul.md"), "utf8")).toBe("local divergent edit");
    const state = JSON.parse(await readFile(join(root, ".matrix-home-mirror", "state.json"), "utf8"));
    const conflict = state.conflicts["system/soul.md"];
    expect(await readFile(join(root, ".matrix-home-mirror", conflict.artifact), "utf8")).toBe("remote divergent edit");
    await other.start();
    expect(await readFile(join(otherRoot, "system/soul.md"), "utf8")).toBe("remote divergent edit");
  });

  it.each(["missing", "corrupt"])("preserves both originals when the durable baseline is %s", async (kind) => {
    const { root, make } = await fixture("system/soul.md", "remote original");
    const statePath = join(root, ".matrix-home-mirror", "state.json");
    if (kind === "missing") await rm(statePath); else await writeFile(statePath, "not valid JSON");
    await writeFile(join(root, "system/soul.md"), "local original");
    await make().start();
    expect(await readFile(join(root, "system/soul.md"), "utf8")).toBe("local original");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    expect(await readFile(join(root, ".matrix-home-mirror", state.conflicts["system/soul.md"].artifact), "utf8")).toBe("remote original");
  });

  it.each(["other-owner/objects/sha256/foreign", "synthetic-owner/private/unrelated"])("rejects an untrusted conflict object key %s before reading it", async (foreignKey) => {
    const { root, make, r2, manifestDb } = await fixture("system/soul.md", "remote owner soul");
    const meta = await manifestDb.getManifestMeta("synthetic-owner");
    const manifestKey = meta!.accepted_manifest_key!;
    const stored = JSON.parse(r2.store.get(manifestKey)!.toString("utf8"));
    stored.files["system/soul.md"].objectKey = foreignKey;
    stored.files["system/soul.md"].hash = `sha256:${createHash("sha256").update("divergent remote").digest("hex")}`;
    stored.files["system/soul.md"].size = Buffer.byteLength("divergent remote");
    r2.store.set(foreignKey, Buffer.from("divergent remote"));
    r2.store.set(manifestKey, Buffer.from(JSON.stringify(stored)));
    await writeFile(join(root, "system/soul.md"), "local owner soul");
    const get = vi.spyOn(r2, "getObject");
    await expect(make().start()).rejects.toThrow("incomplete");
    expect(get.mock.calls.some(([key]) => key === foreignKey)).toBe(false);
    expect(await readFile(join(root, "system/soul.md"), "utf8")).toBe("local owner soul");
  });

  it("preserves an owner edit made while a remote-only download is pending", async () => {
    const { root, make, r2, manifestDb } = await fixture("system/soul.md", "original soul");
    const otherRoot = await mkdtemp(join(tmpdir(), "matrix-other-peer-")); roots.push(otherRoot);
    const other = createHomeMirror({ r2, manifestDb, homeRoot: otherRoot, userId: "synthetic-owner", peerId: "other", watchLocalChanges: false, logger: { info: () => {}, error: () => {} } }); mirrors.push(other);
    await other.start(); await writeFile(join(otherRoot, "system/soul.md"), "remote edit"); await other.pushLocalFile("system/soul.md"); await other.stop();
    let release!: () => void; let arrived!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { arrived = resolve; });
    const get = r2.getObject.bind(r2); let paused = false;
    vi.spyOn(r2, "getObject").mockImplementation(async (key, options) => {
      const result = await get(key, options);
      if (!paused && key.includes("/objects/sha256/")) { paused = true; arrived(); await pending; }
      return result;
    });
    const starting = make().start(); await entered;
    await writeFile(join(root, "system/soul.md"), "owner edit during download"); release(); await starting;
    expect(await readFile(join(root, "system/soul.md"), "utf8")).toBe("owner edit during download");
    const state = JSON.parse(await readFile(join(root, ".matrix-home-mirror/state.json"), "utf8"));
    expect(await readFile(join(root, ".matrix-home-mirror", state.conflicts["system/soul.md"].artifact), "utf8")).toBe("remote edit");
  });

  it("returns from shutdown after its deadline when the manifest lock stalls, without late publication", async () => {
    const { root, make, manifestDb } = await fixture("system/soul.md", "original soul");
    const active = make(); await active.start();
    const before = await manifestDb.getManifestMeta("synthetic-owner");
    let release!: () => void; let arrived!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { arrived = resolve; });
    const lock = manifestDb.withAdvisoryLock.bind(manifestDb); let paused = false;
    vi.spyOn(manifestDb, "withAdvisoryLock").mockImplementation(async (scope, callback) => {
      if (!paused) { paused = true; arrived(); await pending; }
      return lock(scope, callback);
    });
    await writeFile(join(root, "system/soul.md"), "late unpublished edit");
    const pushing = active.pushLocalFile("system/soul.md");
    // Attach a handler immediately; the late aborted callback must reject normally.
    const settled = pushing.then(() => "done", () => "aborted");
    await entered;
    const stopping = active.stop();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const returned = await Promise.race([stopping.then(() => true), new Promise<boolean>(resolve => { timeout = setTimeout(() => resolve(false), 10_500); })]);
      expect(returned).toBe(true);
    } finally { if (timeout) clearTimeout(timeout); release(); await settled; await stopping; }
    expect((await manifestDb.getManifestMeta("synthetic-owner"))?.version).toBe(before?.version);
    expect(await readFile(join(root, "system/soul.md"), "utf8")).toBe("late unpublished edit");
  }, 15_000);

});
