import { constants, existsSync } from "node:fs";
import { mkdir, mkdtemp, open, opendir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import * as filesystem from "../../packages/gateway/src/app-gallery/filesystem.js";
import { createAppGalleryService } from "../../packages/gateway/src/app-gallery/service.js";
import { indexOwnerApps } from "../../packages/gateway/src/app-gallery/owner-index.js";
import { PinnedDirectory } from "../../packages/gateway/src/app-gallery/pinned-directory.js";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { invalidateAppIndexCache, listUniqueAppManifests, resolveAppBySlug } from "../../packages/gateway/src/app-runtime/app-index.js";
import { registerAppGalleryRoutes } from "../../packages/gateway/src/app-gallery/routes.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";
import { loadGallery, installGalleryApp, openGalleryApp } from "../../home/apps/app-gallery/src/model.js";
import { withOwnerFileMutation } from "../../packages/gateway/src/owner-file-mutations.js";
import { readOwnerSoul } from "../../packages/gateway/src/bots/owner-personality.js";
import { resolveAppBridgeLaunch } from "../../shell/src/lib/app-bridge-launch.js";
import { listAppCatalog } from "../../packages/gateway/src/apps.js";
import { createNativeAppOpenClient } from "../../desktop/src/shared/native-app-open.js";

vi.mock("../../packages/gateway/src/app-gallery/filesystem.js", async original => ({
  ...await original<typeof import("../../packages/gateway/src/app-gallery/filesystem.js")>(),
  pinDirectory: vi.fn(), readLimited: vi.fn(), readTemplate: vi.fn(), createPrivateStage: vi.fn(),
}));
const homes: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.resetAllMocks(); await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true }))); });
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function home() { const path = await mkdtemp(join(tmpdir(), "gallery-owner-coordination-")); homes.push(path); await mkdir(join(path, "apps")); return path; }
const definition = { id: "folio", name: "Folio", collection: "personal", category: "Finance", description: "A ledger", tagline: "Your spending", icon: "wallet", accent: "forest", view: "finance", entity: "Expense", fields: [{ key: "amount", label: "Amount", kind: "money" }], services: [], importGoal: "Extract receipts", highlights: ["Currency totals"] };
async function fixture(window: "mkdir-open" | "manifest" | "cleanup", fail = false) {
  const homePath = await home(), entered = deferred(), released = deferred();
  // Portable directory doubles exercise service/route wiring; real Linux capabilities have separate suites.
  class Directory {
    constructor(readonly path: string) {}
    async close() {}
    async identity() { const info = await stat(this.path); return { dev: info.dev, ino: info.ino }; }
    async child(name: string): Promise<Directory> { if (name.includes("\\")) await PinnedDirectory.prototype.child.call(this as unknown as PinnedDirectory, name); const path = join(this.path, name); const info = await stat(path); if (!info.isDirectory()) throw Object.assign(new Error("Not directory"), { code: "ENOTDIR" }); return new Directory(path); }
    async createChild(name: string): Promise<Directory> {
      await mkdir(join(this.path, name));
      if (name === "folio" && window === "mkdir-open") { entered.resolve(); await released.promise; }
      return this.child(name);
    }
    async ensureChild(name: string): Promise<Directory> { try { return await this.createChild(name); } catch (error) { if (!filesystem.isFsError(error, "EEXIST")) throw error; return this.child(name); } }
    async entries() { return opendir(this.path); }
    // The gallery's starter record is written through the same capabilities.
    async isPrivate() { return true; }
    async openFile(name: string, flags: number) { return open(join(this.path, name), flags | constants.O_NOFOLLOW, 0o600); }
    async readFile(name: string, maxBytes: number) {
      const directory = { openFile: async (_name: string, flags: number) => open(join(this.path, name), flags | constants.O_NOFOLLOW) };
      return PinnedDirectory.prototype.readFile.call(directory as PinnedDirectory, name, maxBytes);
    }
  }
  const bytes: Buffer[] = [];
  const stage = {
    async write(value: Buffer) { bytes.push(value); return String(bytes.length - 1); },
    async publish(name: string, destination: Directory, leaf: string) {
      if (leaf === "matrix.json" && window === "manifest") { entered.resolve(); await released.promise; }
      if (fail && leaf === "matrix.json") throw new Error("Publication failure");
      await writeFile(join(destination.path, leaf), bytes[Number(name)], { flag: "wx" });
    },
    release: vi.fn(async () => { if (window === "cleanup") { entered.resolve(); await released.promise; } }),
  };
  vi.mocked(filesystem.pinDirectory).mockImplementation(async path => new Directory(path) as unknown as Awaited<ReturnType<typeof filesystem.pinDirectory>>);
  vi.mocked(filesystem.readLimited).mockImplementation(async path => Buffer.from(path.endsWith("catalog.json") ? JSON.stringify({ version: 1, apps: [definition] }) : "icon"));
  vi.mocked(filesystem.readTemplate).mockImplementation(async () => new Map([["dist/index.html", Buffer.from("__MATRIX_APP_DEFINITION__")], ["index.html", Buffer.from("__MATRIX_APP_DEFINITION__")], ["src/definition.json", Buffer.from("{}")]]));
  vi.mocked(filesystem.createPrivateStage).mockResolvedValue(stage as unknown as Awaited<ReturnType<typeof filesystem.createPrivateStage>>);
  const app = new Hono(); registerFileRoutes(app, { homePath });
  return { homePath, app, service: createAppGalleryService({ homePath, catalogPath: "/catalog.json" }), entered, released, stage };
}
function galleryBridge(homePath: string) {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
  registerAppGalleryRoutes(app, { homePath, catalogPath: "/catalog.json", ownerIds: ["owner"] });
  return {
    async gatewayFetch(url: string, init?: RequestInit) {
      const response = await app.request(url, init);
      if (!response.ok) throw new Error("Request failed");
      return response.json();
    },
    integrations: async () => [], openApp: vi.fn(),
  };
}
function json(body: unknown): RequestInit { return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }; }
it.each(["manifest", "cleanup"] as const)("Settings SOUL waits through Gallery %s and publishes Rick without a nested owner lock", async window => {
  const f = await fixture(window);
  await mkdir(join(f.homePath, "system"));
  await writeFile(join(f.homePath, "system/soul.md"), "Complete original personality", { mode: 0o640 });
  const before = await stat(join(f.homePath, "system/soul.md"));
  const install = f.service.install("folio"); await f.entered.promise;
  let settled = false;
  const save = f.app.request("/files/system/soul.md", { method: "PUT", body: "Complete Rick personality" })
    .then(response => { settled = true; return response; });
  try {
    await setImmediate(); await setImmediate();
    expect(settled).toBe(false);
    expect(await readOwnerSoul(f.homePath)).toBe("Complete original personality");
  } finally { f.released.resolve(); await Promise.allSettled([install, save]); }
  expect(await install).toMatchObject({ status: "installed" });
  expect((await save).status).toBe(200);
  expect(await readOwnerSoul(f.homePath)).toBe("Complete Rick personality");
  const after = await stat(join(f.homePath, "system/soul.md"));
  expect([after.mode & 0o777, after.uid, after.gid]).toEqual([0o640, before.uid, before.gid]);
  expect(JSON.parse(await readFile(join(f.homePath, "apps/folio/matrix.json"), "utf8")).slug).toBe("folio");
});

it("an admitted SOUL save blocks Gallery directory access and releases both operations", async () => {
  const f = await fixture("cleanup"), entered = deferred(), released = deferred(), app = new Hono();
  await mkdir(join(f.homePath, "system"));
  await writeFile(join(f.homePath, "system/soul.md"), "Complete original personality");
  registerFileRoutes(app, {
    homePath: f.homePath, getOwnerId: () => "owner",
    projectPathAdmission: {
      async withPaths(input, operation) {
        expect(input.paths).toEqual(["system/soul.md"]);
        entered.resolve(); await released.promise; return operation();
      },
      async withStoredPaths(_input, operation) { return operation(); },
    },
  });
  const save = app.request("/files/system/soul.md", { method: "PUT", body: "Complete Rick personality" });
  await entered.promise;
  const install = f.service.install("folio");
  try {
    await setImmediate(); await setImmediate();
    expect(filesystem.pinDirectory).not.toHaveBeenCalled();
    expect(existsSync(join(f.homePath, "apps/folio"))).toBe(false);
    expect(await readOwnerSoul(f.homePath)).toBe("Complete original personality");
  } finally { released.resolve(); f.released.resolve(); await Promise.allSettled([save, install]); }
  expect((await save).status).toBe(200);
  expect(await install).toMatchObject({ status: "installed" });
  expect(await readOwnerSoul(f.homePath)).toBe("Complete Rick personality");
});

it.each(["mkdir-open", "manifest", "cleanup"] as const)("owner rename/replacement waits through gallery %s window", async window => {
  const f = await fixture(window); const install = f.service.install("folio"); await f.entered.promise;
  let renamed = false, replaced = false;
  const rename = f.app.request("/api/files/rename", json({ from: "apps/folio", to: "apps/moved" })).then(response => { renamed = true; return response; });
  const replacement = f.app.request("/api/files/mkdir", json({ path: "apps/folio" })).then(response => { replaced = true; return response; });
  try {
    await setImmediate(); await setImmediate();
    expect(renamed).toBe(false); expect(replaced).toBe(false); expect(existsSync(join(f.homePath, "apps/moved"))).toBe(false);
  } finally { f.released.resolve(); await Promise.allSettled([install, rename, replacement]); }
  expect(await install).toMatchObject({ status: "installed" });
  expect((await rename).status).toBe(200); expect((await replacement).status).toBe(200);
  expect(JSON.parse(await readFile(join(f.homePath, "apps/moved/matrix.json"), "utf8")).slug).toBe("folio");
  expect(existsSync(join(f.homePath, "apps/folio/matrix.json"))).toBe(false);
});
it("failure holds coordination through cleanup and then releases it", async () => {
  const f = await fixture("cleanup", true), install = f.service.install("folio").catch(error => error); await f.entered.promise;
  let mutated = false;
  const mutation = f.app.request("/api/files/rename", json({ from: "apps/folio", to: "apps/failed" })).then(response => { mutated = true; return response; });
  try { await setImmediate(); expect(mutated).toBe(false); } finally { f.released.resolve(); }
  expect(await install).toBeInstanceOf(Error); expect((await mutation).status).toBe(200); expect(f.stage.release).toHaveBeenCalledOnce();
  expect(existsSync(join(f.homePath, "apps/failed/matrix.json"))).toBe(false);
});
it.each([
  ["/api/files/mkdir", json({ path: "created" })], ["/api/files/touch", json({ path: "new.txt", content: "new" })],
  ["/api/files/duplicate", json({ path: "file.txt" })], ["/api/files/rename", json({ from: "file.txt", to: "renamed.txt" })],
  ["/api/files/copy", json({ from: "file.txt", to: "copy.txt" })], ["/api/files/delete", json({ path: "file.txt" })],
  ["/api/files/trash/restore", json({ trashPath: ".trash/old.txt" })], ["/api/files/trash/empty", json({})],
  ["/files/owner.txt", { method: "PUT", body: "owner text" }],
  ["/api/files/blob?path=upload.txt", { method: "PUT", body: "binary bytes" }],
  ["/api/files/blob?path=temporary/desktop-chat/attachment.txt", { method: "DELETE" }],
])("every registered owner mutation waits: %s", async (url, init) => {
  const homePath = await home(); await writeFile(join(homePath, "file.txt"), "original");
  await mkdir(join(homePath, ".trash")); await writeFile(join(homePath, ".trash/old.txt"), "old");
  await writeFile(join(homePath, ".trash/.manifest.json"), JSON.stringify([{ name: "old.txt", originalPath: "old.txt", deletedAt: new Date(0).toISOString(), trashPath: ".trash/old.txt" }]));
  const entered = deferred(), released = deferred();
  const hold = withOwnerFileMutation(homePath, async () => { entered.resolve(); await released.promise; }); await entered.promise;
  const app = new Hono(); registerFileRoutes(app, { homePath });
  let settled = false; const response = app.request(url, init).then(response => { settled = true; return response; });
  try {
    await setImmediate(); await setImmediate(); expect(settled).toBe(false);
    expect((await app.request("/api/files/stat?path=file.txt")).status).toBe(200);
    expect((await app.request("/api/files/mkdir", { method: "BOGUS" })).status).toBe(404);
  } finally { released.resolve(); await hold; await response; }
  expect((await response).status).toBe(200);
});
it("coordinates resolved home aliases, releases failures, and isolates other homes", async () => {
  const homePath = await home(), entered = deferred(), released = deferred(), order: string[] = [];
  const first = withOwnerFileMutation(homePath, async () => { entered.resolve(); await released.promise; throw new Error("failure"); }).catch(error => error); await entered.promise;
  const second = withOwnerFileMutation(join(homePath, "child/.."), async () => { order.push("second"); });
  await withOwnerFileMutation(resolve(homePath, "../other-owner"), async () => { order.push("other"); });
  expect(order).toEqual(["other"]); released.resolve(); expect(await first).toBeInstanceOf(Error); await second;
  expect(order).toEqual(["other", "second"]); await expect(withOwnerFileMutation(homePath, async () => "available")).resolves.toBe("available");
});
it("caps 32 pending operations per home and returns a safe File API 503, then drains capacity", async () => {
  const homePath = await home(), entered = deferred(), released = deferred();
  const first = withOwnerFileMutation(homePath, async () => { entered.resolve(); await released.promise; }); await entered.promise;
  const pending = Array.from({ length: 32 }, () => withOwnerFileMutation(homePath, async () => {}));
  const app = new Hono(); registerFileRoutes(app, { homePath });
  try {
    const response = await app.request("/api/files/mkdir", json({ path: "private-path" }));
    expect(response.status).toBe(503); expect(await response.json()).toEqual({ error: "File service unavailable" });
    expect(existsSync(join(homePath, "private-path"))).toBe(false);
  } finally { released.resolve(); await Promise.all([first, ...pending]); }
  expect((await app.request("/api/files/mkdir", json({ path: "after-drain" }))).status).toBe(200);
});
it("caps 64 active home keys without evicting holders and deletes keys after settlement", async () => {
  const base = await home(), released = deferred(), entered: Promise<void>[] = [];
  const holds = Array.from({ length: 64 }, (_, index) => {
    const started = deferred(); entered.push(started.promise);
    return withOwnerFileMutation(join(base, String(index)), async () => { started.resolve(); await released.promise; });
  });
  await Promise.all(entered);
  try { await expect(withOwnerFileMutation(join(base, "overflow"), async () => {})).rejects.toMatchObject({ status: 503 }); }
  finally { released.resolve(); await Promise.all(holds); }
  await expect(withOwnerFileMutation(join(base, "overflow"), async () => "released")).resolves.toBe("released");
});

it.skipIf(process.platform !== "linux")("holds the actual Linux mkdir-to-open interval against the owner rename API", async () => {
  const f = await fixture("manifest");
  const actual = await vi.importActual<typeof import("../../packages/gateway/src/app-gallery/filesystem.js")>("../../packages/gateway/src/app-gallery/filesystem.js");
  vi.mocked(filesystem.pinDirectory).mockImplementation(actual.pinDirectory);
  vi.mocked(filesystem.createPrivateStage).mockImplementation(actual.createPrivateStage);
  const entered = deferred(), released = deferred(), child = PinnedDirectory.prototype.child;
  vi.spyOn(PinnedDirectory.prototype, "child").mockImplementation(async function (this: PinnedDirectory, name: string) {
    if (name === "folio" && existsSync(`${this.path}/${name}`)) { entered.resolve(); await released.promise; }
    return child.call(this, name);
  });
  const install = f.service.install("folio"); await entered.promise;
  let renamed = false;
  const rename = f.app.request("/api/files/rename", json({ from: "apps/folio", to: "apps/moved" })).then(response => { renamed = true; return response; });
  try { await setImmediate(); expect(renamed).toBe(false); }
  finally { released.resolve(); await Promise.allSettled([install, rename]); }
  expect(await install).toMatchObject({ status: "installed" }); expect((await rename).status).toBe(200);
  expect(JSON.parse(await readFile(join(f.homePath, "apps/moved/matrix.json"), "utf8")).slug).toBe("folio");
});
it("retains body limits and releases a rejected request before subsequent writes", async () => {
  const homePath = await home(), app = new Hono(); registerFileRoutes(app, { homePath });
  const response = await app.request("/files/oversized.txt", { method: "PUT", body: "x".repeat(10 * 1024 * 1024 + 1) });
  expect(response.status).toBe(413); expect(existsSync(join(homePath, "oversized.txt"))).toBe(false);
  expect((await app.request("/files/valid.txt", { method: "PUT", body: "valid" })).status).toBe(200);
});
it("an admitted File API write blocks the installer before its first owner-directory access", async () => {
  const f = await fixture("manifest"), entered = deferred(), released = deferred(), app = new Hono();
  registerFileRoutes(app, {
    homePath: f.homePath, getOwnerId: () => "owner",
    projectPathAdmission: {
      async withPaths(_input, operation) { entered.resolve(); await released.promise; return operation(); },
      async withStoredPaths(_input, operation) { return operation(); },
    },
  });
  const write = app.request("/api/files/touch", json({ path: "owner.txt", content: "owner" })); await entered.promise;
  const install = f.service.install("folio");
  try {
    await setImmediate(); expect(filesystem.pinDirectory).not.toHaveBeenCalled(); expect(existsSync(join(f.homePath, "apps/folio"))).toBe(false);
  } finally { released.resolve(); f.released.resolve(); await Promise.allSettled([write, install]); }
  expect((await write).status).toBe(200); expect(await install).toMatchObject({ status: "installed" });
});

it.each(["apps/renamed-ledger", "apps/finance/renamed-ledger"])("keeps a moved Gallery app launchable at %s without publishing a duplicate", async moved => {
  const f = await fixture("cleanup"); f.released.resolve(); await f.service.install("folio");
  await mkdir(join(f.homePath, "apps/finance"));
  invalidateAppIndexCache(); await listUniqueAppManifests(join(f.homePath, "apps"));
  expect((await f.app.request("/api/files/rename", json({ from: "apps/folio", to: moved }))).status).toBe(200);
  await writeFile(join(f.homePath, moved, "owner.txt"), "keep owner edit");
  const listing = await f.service.list();
  await expect(f.service.install("folio")).resolves.toMatchObject({ status: "already_installed", path: moved });
  expect(listing).toMatchObject([{ id: "folio", installed: true, launchPath: moved }]);
  const bridge = galleryBridge(f.homePath);
  const client = await loadGallery(bridge);
  expect(client.apps[0].launchPath).toBe(moved);
  expect(await installGalleryApp(bridge, "folio")).toMatchObject({ status: "already_installed", path: moved });
  await openGalleryApp(bridge, client.apps[0]);
  expect(bridge.openApp).toHaveBeenCalledWith("Folio", "matrix-app:folio");
  expect(existsSync(join(f.homePath, "apps/folio"))).toBe(false);
  expect(await readFile(join(f.homePath, moved, "owner.txt"), "utf8")).toBe("keep owner edit");
  invalidateAppIndexCache();
  expect((await listUniqueAppManifests(join(f.homePath, "apps"))).map(app => app.slug)).toEqual(["folio"]);
  expect(await resolveAppBySlug(join(f.homePath, "apps"), "folio")).toMatchObject({ ok: true, entry: { relativePath: moved.slice(5) } });
});
it("isolates an oversized valid owner manifest and preserves it on installation conflict", async () => {
  const f = await fixture("cleanup"); f.released.resolve(); await f.service.install("folio");
  const path = join(f.homePath, "apps/folio/matrix.json");
  const manifest = JSON.parse(await readFile(path, "utf8")); manifest.description = "owner description ".repeat(3000);
  const bytes = JSON.stringify(manifest);
  expect((await f.app.request("/files/apps/folio/matrix.json", { method: "PUT", body: bytes })).status).toBe(200);
  vi.mocked(filesystem.readLimited).mockImplementation(async source => Buffer.from(source.endsWith("catalog.json") ? JSON.stringify({ version: 1, apps: [definition, { ...definition, id: "focus", name: "Focus" }] }) : "icon"));
  const app = new Hono();
  app.use("*", async (c,next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c,"owner"); await next(); });
  registerAppGalleryRoutes(app, { homePath: f.homePath, catalogPath: "/catalog.json", ownerIds: ["owner"] });
  const listed = await app.request("/api/app-gallery"); expect(listed.status).toBe(200);
  expect((await listed.json()).apps).toMatchObject([{ id: "folio", installed: false }, { id: "focus", installed: false }]);
  expect((await app.request("/api/app-gallery/folio/install", json({}))).status).toBe(409);
  expect(await readFile(path,"utf8")).toBe(bytes);
});

it("preserves duplicate owner slugs and reports a conflict instead of selecting either copy", async () => {
  const f = await fixture("cleanup"); f.released.resolve(); await f.service.install("folio");
  const original = await readFile(join(f.homePath,"apps/folio/matrix.json"));
  await mkdir(join(f.homePath,"apps/another-folio"));
  await writeFile(join(f.homePath,"apps/another-folio/matrix.json"),original);
  await expect(f.service.list()).resolves.toMatchObject([{ id: "folio", installed: false }]);
  await expect(f.service.install("folio")).rejects.toMatchObject({ status: 409 });
  expect(await readFile(join(f.homePath,"apps/folio/matrix.json"))).toEqual(original);
  expect(await readFile(join(f.homePath,"apps/another-folio/matrix.json"))).toEqual(original);
});

it("an unrelated symlink manifest leaves the authenticated Gallery usable and new installation closed", async () => {
  const f = await fixture("cleanup"); f.released.resolve(); await f.service.install("folio");
  await mkdir(join(f.homePath, "apps/custom"));
  const outside = join(f.homePath, "private-manifest.json");
  await writeFile(outside, "keep private owner content");
  await symlink(outside, join(f.homePath, "apps/custom/matrix.json"));
  vi.mocked(filesystem.readLimited).mockImplementation(async source => Buffer.from(source.endsWith("catalog.json") ? JSON.stringify({ version: 1, apps: [definition, { ...definition, id: "focus", name: "Focus" }] }) : "icon"));
  const bridge = galleryBridge(f.homePath);
  const listed = await loadGallery(bridge);
  expect(listed.apps).toMatchObject([{ id: "folio", installed: false }, { id: "focus", installed: false }]);
  await expect(f.service.install("focus")).rejects.toMatchObject({ status: 409 });
  expect(existsSync(join(f.homePath, "apps/focus"))).toBe(false);
  expect(await readFile(outside, "utf8")).toBe("keep private owner content");
});


it("keeps Gallery usable after the actual File API creates an unsupported owner folder name", async () => {
  const f = await fixture("cleanup"); f.released.resolve();
  await mkdir(join(f.homePath, "apps/custom"));
  const unsupported = "apps/custom\\backup";
  expect((await f.app.request("/api/files/rename", json({ from: "apps/custom", to: unsupported }))).status).toBe(200);
  const bridge = galleryBridge(f.homePath);
  await expect(loadGallery(bridge)).resolves.toMatchObject({ apps: [{ id: "folio", installed: false }] });
  await expect(f.service.install("folio")).rejects.toMatchObject({ status: 409 });
  expect(existsSync(join(f.homePath, unsupported))).toBe(true);
  expect(existsSync(join(f.homePath, "apps/folio"))).toBe(false);
});


it("keeps authenticated Gallery listing usable when an owner manifest triggers a schema transform rejection", async () => {
  const f = await fixture("cleanup"); f.released.resolve(); await f.service.install("folio");
  await mkdir(join(f.homePath, "apps/custom"));
  const bytes = JSON.stringify({ slug: "custom", name: "Custom", distributionStatus: "owner-authored" });
  expect((await f.app.request("/files/apps/custom/matrix.json", { method: "PUT", body: bytes })).status).toBe(200);
  await expect(loadGallery(galleryBridge(f.homePath))).resolves.toMatchObject({ apps: [{ id: "folio", installed: true }] });
  await expect(f.service.install("folio")).resolves.toMatchObject({ status: "already_installed" });
  expect(await readFile(join(f.homePath, "apps/custom/matrix.json"), "utf8")).toBe(bytes);
});


it.each(["\n", "\t", "\r", "\u007f"])("keeps authenticated Gallery usable after File API renames an installed app with control %j", async control => {
  const f = await fixture("cleanup"); f.released.resolve(); await f.service.install("folio");
  const unsupported = `apps/folio${control}backup`;
  expect((await f.app.request("/api/files/rename", json({ from: "apps/folio", to: unsupported }))).status).toBe(200);
  const bytes = await readFile(join(f.homePath, unsupported, "matrix.json"), "utf8");
  vi.mocked(filesystem.readLimited).mockImplementation(async source => Buffer.from(source.endsWith("catalog.json")
    ? JSON.stringify({ version: 1, apps: [definition, { ...definition, id: "focus", name: "Focus" }] }) : "icon"));
  await expect(loadGallery(galleryBridge(f.homePath))).resolves.toMatchObject({ apps: [{ id: "folio", installed: false }, { id: "focus", installed: false }] });
  await expect(f.service.install("folio")).rejects.toMatchObject({ status: 409 });
  await expect(f.service.install("focus")).rejects.toMatchObject({ status: 409 });
  expect(existsSync(join(f.homePath, "apps/folio"))).toBe(false);
  expect(existsSync(join(f.homePath, "apps/focus"))).toBe(false);
  expect(await readFile(join(f.homePath, unsupported, "matrix.json"), "utf8")).toBe(bytes);
});

it.each([' ', '\t', '\n'])("isolates blank owner names %j on canonical and moved paths without changing owner bytes", async name => {
  const f = await fixture("cleanup"); f.released.resolve(); await f.service.install("folio");
  for (const path of ['apps/folio', 'apps/moved-folio']) {
    if (path !== 'apps/folio') expect((await f.app.request('/api/files/rename', json({ from: 'apps/folio', to: path }))).status).toBe(200);
    const manifestPath = join(f.homePath, path, 'matrix.json');
    const bytes = JSON.stringify({ ...JSON.parse(await readFile(manifestPath, 'utf8')), name });
    expect((await f.app.request(`/files/${path}/matrix.json`, { method: 'PUT', body: bytes })).status).toBe(200);
    await expect(loadGallery(galleryBridge(f.homePath))).resolves.toMatchObject({ apps: [{ id: 'folio', installed: false }] });
    await expect(f.service.install('folio')).rejects.toMatchObject({ status: 409 });
    expect(await readFile(manifestPath, 'utf8')).toBe(bytes);
  }
});
it.each([256, 257])("keeps the %i-character owner name boundary aligned with actual Web/Electron openers", async length => {
  const f = await fixture("cleanup"); f.released.resolve(); await f.service.install("folio");
  for (const path of ["apps/folio", "apps/moved-folio"]) {
    if (path !== "apps/folio") expect((await f.app.request("/api/files/rename", json({ from: "apps/folio", to: path }))).status).toBe(200);
    const manifestPath = join(f.homePath, path, "matrix.json"), name = "x".repeat(length);
    const bytes = JSON.stringify({ ...JSON.parse(await readFile(manifestPath, "utf8")), name });
    expect((await f.app.request(`/files/${path}/matrix.json`, { method: "PUT", body: bytes })).status).toBe(200);
    const bridge = galleryBridge(f.homePath), client = await loadGallery(bridge);
    const row = client.apps[0];
    expect(row.installed).toBe(length === 256);
    if (length === 256) {
      await expect(f.service.install("folio")).resolves.toMatchObject({ status: "already_installed", name, path });
      const invoke = vi.fn(async () => undefined), nativeOpen = createNativeAppOpenClient(invoke);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([{ slug: "folio", name, path: `/files/${path}/index.html` }]))));
      try {
        bridge.openApp.mockImplementation(async (title: string, reference: string) => {
          const target = await resolveAppBridgeLaunch(title, reference, new AbortController().signal);
          expect(target).toEqual({ name, path: "apps/folio/index.html" }); nativeOpen(target.name, target.path);
        });
        await openGalleryApp(bridge, row); expect(invoke).toHaveBeenCalledWith({ name, path: "apps/folio/index.html" });
      } finally { vi.unstubAllGlobals(); }
    } else {
      await expect(f.service.install("folio")).rejects.toMatchObject({ status: 409 });
      expect(row.launchPath).toBeUndefined(); expect(row.installedName).toBeUndefined();
      await expect(openGalleryApp(bridge, row)).rejects.toThrow(); expect(bridge.openApp).not.toHaveBeenCalled();
    }
    expect(await readFile(manifestPath, "utf8")).toBe(bytes);
  }
});
it.each(['\n', '\t', '\r', '\u007f'])("does not assert a runnable installation when a skipped owner copy hides a duplicate slug %j", async control => {
  const f = await fixture('cleanup'); f.released.resolve(); await f.service.install('folio');
  const original = await readFile(join(f.homePath, 'apps/folio/matrix.json'), 'utf8');
  await mkdir(join(f.homePath, 'apps/copy'));
  await writeFile(join(f.homePath, 'apps/copy/matrix.json'), original);
  const skipped = `apps/copy${control}backup`;
  expect((await f.app.request('/api/files/rename', json({ from: 'apps/copy', to: skipped }))).status).toBe(200);
  await expect(loadGallery(galleryBridge(f.homePath))).resolves.toMatchObject({ apps: [{ id: 'folio', installed: false }] });
  await expect(f.service.install('folio')).rejects.toMatchObject({ status: 409 });
  expect(await readFile(join(f.homePath, 'apps/folio/matrix.json'), 'utf8')).toBe(original);
  expect(await readFile(join(f.homePath, skipped, 'matrix.json'), 'utf8')).toBe(original);
});

// Descriptor traversal can reach paths beyond an OS absolute-path limit. A bounded
// directory double keeps the complete-path/client contract portable on macOS.
it.each([4096, 4097, 4100])("bounds the complete owner launch path at %i characters without hiding Gallery", async length => {
  const f = await fixture("cleanup"); f.released.resolve(); await f.service.install("folio");
  const bytes = await readFile(join(f.homePath, "apps/folio/matrix.json"));
  const names = Array.from({ length: 16 }, (_, index) => "a".repeat(index === 15 ? length - 3845 : 255));
  const path = `apps/${names.join("/")}`; expect(path.length).toBe(length);
  const reads = vi.fn(async () => bytes);
  function directory(depth: number): PinnedDirectory {
    return {
      async close() {},
      async *entries() { if (depth < names.length) yield { name: names[depth], isDirectory: () => true }; },
      async child(name: string) { if (name !== names[depth]) throw Object.assign(new Error("Missing directory"), { code: "ENOENT" }); return directory(depth + 1); },
      async readFile() {
        if (depth === names.length) return reads();
        throw Object.assign(new Error("No manifest"), { code: "ENOENT" });
      },
    } as unknown as PinnedDirectory;
  }
  const apps = directory(0);
  const owner = { async close() {}, async child(name: string) { expect(name).toBe("apps"); return apps; } } as unknown as PinnedDirectory;
  vi.mocked(filesystem.pinDirectory).mockResolvedValue(owner);
  vi.mocked(filesystem.readLimited).mockImplementation(async source => Buffer.from(source.endsWith("catalog.json")
    ? JSON.stringify({ version: 1, apps: [definition, { ...definition, id: "focus", name: "Focus" }] }) : "icon"));
  const index = await indexOwnerApps(apps);
  expect(index.unavailable).toBe(length > 4096);
  expect(index.entries.has("folio")).toBe(length <= 4096);
  await expect(loadGallery(galleryBridge(f.homePath))).resolves.toMatchObject({ apps: [
    { id: "folio", installed: length <= 4096, ...(length <= 4096 ? { launchPath: path } : {}) },
    { id: "focus", installed: false },
  ] });
  if (length > 4096) {
    await expect(f.service.install("folio")).rejects.toMatchObject({ status: 409 });
    expect(reads).not.toHaveBeenCalled();
  }
  expect(await readFile(join(f.homePath, "apps/folio/matrix.json"))).toEqual(bytes);
});

it.each(["%", "?", "#", ":"])("preserves URL-ambiguous owner folders %s without advertising Open", async character => {
 const f=await fixture("cleanup"); f.released.resolve(); await f.service.install("folio");
 const path=`apps/folio${character}backup`,bytes=await readFile(join(f.homePath,"apps/folio/matrix.json"));
 expect((await f.app.request("/api/files/rename",json({from:"apps/folio",to:path}))).status).toBe(200);
 expect((await f.service.list())[0]).toMatchObject({installed:false});
 await expect(f.service.install("folio")).rejects.toMatchObject({status:409});
 expect(await readFile(join(f.homePath,path,"matrix.json"))).toEqual(bytes);
});
it.each([false,true])("reserves a legacy HTML identity before or after runtime installation (%s)",async installed=>{
 const f=await fixture("cleanup");f.released.resolve();if(installed)await f.service.install("folio");
 const bytes="<!doctype html><title>Owner app</title>";await writeFile(join(f.homePath,"apps/folio.html"),bytes);
 const {apps:catalog}=await listAppCatalog(f.homePath);expect(catalog.find(row=>row.path.endsWith("folio.html"))).toBeDefined();
 expect(catalog.find(row=>row.slug==="folio")).toBeUndefined();
 expect((await f.service.list())[0]).toMatchObject({installed:false});
 await expect(f.service.install("folio")).rejects.toMatchObject({status:409});
 expect(await readFile(join(f.homePath,"apps/folio.html"),"utf8")).toBe(bytes);
 if(!installed)expect(existsSync(join(f.homePath,"apps/folio"))).toBe(false);
});
it.each([{hidden:true},{designs:["winxp"]}])("reserves an owner app excluded from the launch catalog %j",async excluded=>{
 const f=await fixture("cleanup");f.released.resolve();await f.service.install("folio");
 const path=join(f.homePath,"apps/folio/matrix.json"),manifest=JSON.parse(await readFile(path,"utf8"));
 const bytes=JSON.stringify({...manifest,...excluded});await writeFile(path,bytes);invalidateAppIndexCache();
 expect((await listAppCatalog(f.homePath)).apps.find(row=>row.slug==="folio")).toBeUndefined();
 expect((await f.service.list())[0]).toMatchObject({installed:false});
 await expect(f.service.install("folio")).rejects.toMatchObject({status:409});
 expect(await readFile(path,"utf8")).toBe(bytes);
 if("designs" in excluded){await mkdir(join(f.homePath,"system"));await writeFile(join(f.homePath,"system/theme.json"),JSON.stringify({style:"winxp"}));}
 else await writeFile(path,JSON.stringify(manifest));
 invalidateAppIndexCache();expect((await listAppCatalog(f.homePath)).apps.find(row=>row.slug==="folio")).toBeDefined();
 expect((await f.service.list())[0]).toMatchObject({installed:true});
});
it("rejects a legacy identity introduced while staging without publishing a manifest",async()=>{
 const f=await fixture("cleanup");f.released.resolve();const original=filesystem.readTemplate;
 vi.mocked(original).mockImplementationOnce(async()=>{await writeFile(join(f.homePath,"apps/folio.html"),"Owner late file");return new Map([["dist/index.html",Buffer.from("__MATRIX_APP_DEFINITION__")],["index.html",Buffer.from("__MATRIX_APP_DEFINITION__")],["src/definition.json",Buffer.from("{}")]]);});
 await expect(f.service.install("folio")).rejects.toMatchObject({status:409});
 expect(await readFile(join(f.homePath,"apps/folio.html"),"utf8")).toBe("Owner late file");
 expect(existsSync(join(f.homePath,"apps/folio/matrix.json"))).toBe(false);
});
it("caps request-scoped legacy identities and refuses readiness after overflow",async()=>{
 const apps={async *entries(){for(let i=0;i<600;i++)yield {name:`legacy-${i}.html`,isDirectory:()=>false,isFile:()=>true};}} as unknown as PinnedDirectory;
 const index=await indexOwnerApps(apps);expect(index.entries.size).toBe(512);expect(index.unavailable).toBe(true);
});
