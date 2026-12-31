import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateAppIndexCache } from "../../../packages/gateway/src/app-runtime/app-index";
import { registerAppOs } from "../../../packages/gateway/src/server/app-os-routes";
import { createAppOsGrantStore, type AppOsGrantStore } from "../../../packages/gateway/src/app-os/grant-store";
import { createInstallationLocator } from "../../../packages/gateway/src/app-os/installations";
import { registerAppManagementRoutes } from "../../../packages/gateway/src/server/app-management-routes";
import { registerFileRoutes } from "../../../packages/gateway/src/server/file-routes";
import { createHomeMirror, type HomeMirror } from "../../../packages/gateway/src/sync/home-mirror";
import { createPeerRegistry } from "../../../packages/gateway/src/sync/ws-events";
import { createFakeManifestDb, createFakeR2 } from "../sync/fixtures/home-mirror-storage.js";
import { resolveEligibleApp } from "../../../packages/gateway/src/app-os/trust";
import { bindingOf, createHome, installApp, removeHome } from "./helpers";

// Fault detected: an approval outlives its app, or ends although the app was only edited.
let home: string;
let store: AppOsGrantStore;
beforeEach(async () => { home = await createHome(); store = createAppOsGrantStore({ homePath: home }); });
afterEach(async () => { await store.close(); await removeHome(home); });

const scopes = async (app: string) => {
  const resolved = await resolveEligibleApp(home, app);
  return resolved ? store.scopes(resolved) : null;
};
async function approved(slug: string, dir = slug): Promise<string> {
  const appDir = await installApp(home, slug, { dir });
  await store.grant(async () => (await resolveEligibleApp(home, slug))!, "terminal.control");
  expect(await scopes(slug)).toEqual(["terminal.control"]);
  return appDir;
}
const stored = async () => (await store.list()).map(entry => entry.identity).sort();

describe("removal through gateway routes", () => {
  function routes() {
    const app = new Hono();
    registerAppManagementRoutes(app, { homePath: home, appRemoval: store.removing });
    registerFileRoutes(app, { homePath: home, appRemoval: store.removing });
    return async (method: string, path: string, body: unknown) =>
      (await app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status;
  }

  it.each([
    ["the app delete API", "DELETE", "/api/apps/term", {}],
    ["the app rename API", "PUT", "/api/apps/term/rename", { name: "Moved" }],
    ["trash of its directory", "POST", "/api/files/delete", { path: "apps/term" }],
    ["trash of its manifest", "POST", "/api/files/delete", { path: "apps/term/matrix.json" }],
    ["a rename of its directory", "POST", "/api/files/rename", { from: "apps/term", to: "apps/moved" }],
    ["a rename of its manifest", "POST", "/api/files/rename", { from: "apps/term/matrix.json", to: "apps/term/old.json" }],
  ])("ends the approval with %s, before the reply", async (_name, method, path, body) => {
    await approved("term");
    await approved("other");
    expect(await routes()(method, path, body)).toBe(200);
    expect(await stored()).toEqual(["other"]);
  });

  it("ends the approvals of every app under a removed directory, known by path or by slug", async () => {
    await approved("lite", "tools/lite");
    // No identity names this directory, so the app is known by its slug.
    await approved("spaced", "tools/My App");
    await approved("toolset");
    const send = routes();
    expect(await send("POST", "/api/files/delete", { path: "apps/tools" })).toBe(200);
    expect(await stored()).toEqual(["toolset"]);
  });

  it("keeps the approval after edits, a new display name, and removals that fail", async () => {
    const dir = await approved("term");
    await writeFile(join(dir, "notes.txt"), "x");
    const send = routes();
    expect(await send("PUT", "/api/apps/term/rename", { name: "Term" })).toBe(200);
    expect(await send("POST", "/api/files/delete", { path: "apps/term/notes.txt" })).toBe(200);
    await mkdir(join(home, "apps/taken"));
    expect(await send("POST", "/api/files/rename", { from: "apps/term", to: "apps/taken" })).toBe(409);
    expect(await scopes("term")).toEqual(["terminal.control"]);
  });
});

describe("a manifest found missing", () => {
  it("keeps approvals when the manifest is replaced by a rename or is back at once, as after a git checkout", async () => {
    const dir = await approved("term");
    const manifest = join(dir, "matrix.json");
    const content = await readFile(manifest);
    await writeFile(join(dir, "matrix.json.tmp"), content);
    await rename(join(dir, "matrix.json.tmp"), manifest);
    await store.recheck();
    await rm(manifest);
    const checked = store.recheck();
    await new Promise(resolve => setTimeout(resolve, 300));
    await writeFile(manifest, content);
    await checked;
    expect(await scopes("term")).toEqual(["terminal.control"]);
  });

  it("ends approvals when the manifest stays missing or the directory moved, and tells listeners", async () => {
    const dir = await approved("term");
    await rename(await approved("moved"), join(home, "apps/elsewhere"));
    await approved("kept");
    await writeFile(join(home, "apps/kept/matrix.json"), "{ half written");
    await rm(join(dir, "matrix.json"));
    const changed: string[] = [];
    store.onChanged(identity => { changed.push(identity); });
    await store.recheck();
    expect(await stored()).toEqual(["kept"]);
    expect(changed.sort()).toEqual(["moved", "term"]);
  });

  it("is checked when the gateway starts and when a call finds no app", async () => {
    await rm(join(await approved("term"), "matrix.json"));
    invalidateAppIndexCache();
    const recheck = vi.spyOn(store, "recheck");
    const { authorize } = registerAppOs(new Hono(), { homePath: home, grants: store, terminal: null, terminalOwnerIds: [], env: {} });
    expect(recheck).toHaveBeenCalledTimes(1);
    await recheck.mock.results[0]!.value;
    expect(await stored()).toEqual([]);
    await authorize("term", "terminal.tabs.list", {}, "0".repeat(64));
    expect(recheck).toHaveBeenCalledTimes(2);
  });

  it("concludes nothing from a scan that is cut off or fails", async () => {
    await approved("spaced", "My App");
    const ref = { app: "spaced", binding: await bindingOf(home, "My App") };
    for (let index = 0; index < 5; index++) await mkdir(join(home, `apps/filler-${index}`));
    expect(await createInstallationLocator(home)(ref)).toMatchObject({ state: "installed" });
    const gone = { ...ref, binding: "1:1" };
    expect(await createInstallationLocator(home)(gone)).toEqual({ state: "gone" });
    expect(await createInstallationLocator(home, 3)(gone)).toEqual({ state: "unknown" });
    await rename(join(home, "apps"), join(home, "unmounted"));
    expect(await createInstallationLocator(home)(gone)).toEqual({ state: "unknown" });
  });
});

describe("a removal whose approval cannot be ended on disk", () => {
  it("refuses the approval at once and ends it with the next write", async () => {
    const dir = await approved("term");
    const other = await installApp(home, "other");
    expect(other).toBeTruthy();
    const term = (await resolveEligibleApp(home, "term"))!;
    const grants = join(home, "system/app-os-grants.json");
    const content = await readFile(grants, "utf8");
    await writeFile(grants, "{ broken");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await store.manifestGone(join(dir, "matrix.json"));
    warn.mockRestore();
    await writeFile(grants, content);
    expect(await store.scopes(term)).toEqual([]);
    await store.grant(async () => (await resolveEligibleApp(home, "other"))!, "agents.run");
    expect(await stored()).toEqual(["other"]);
  });
});

describe("home mirror", () => {
  const hash = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
  const mirrors: HomeMirror[] = [];
  let peerHome: string;
  beforeEach(async () => { peerHome = await createHome(); });
  afterEach(async () => {
    await Promise.all(mirrors.splice(0).map(mirror => mirror.stop()));
    await removeHome(peerHome);
  });

  /** A gateway home and a peer, joined by the real mirror and broadcast code over in-memory storage. */
  async function synced() {
    const r2 = createFakeR2();
    const manifestDb = createFakeManifestDb();
    const peerRegistry = createPeerRegistry();
    const make = async (homeRoot: string, peerId: string, extra: object) => {
      const mirror = createHomeMirror({
        homeRoot, peerId, userId: "owner", r2, manifestDb, watchLocalChanges: false, logger: { info() {}, error() {} }, ...extra,
      });
      mirrors.push(mirror);
      await mirror.start();
      return mirror;
    };
    const gateway = await make(home, "gateway", { peerRegistry, onAppManifestGone: store.manifestGone });
    const peer = await make(peerHome, "peer", {});
    const send = async (path: string, content: string, action: "update" | "delete") => {
      if (action === "update") await writeFile(join(peerHome, path), content);
      else await rm(join(peerHome, path));
      await (action === "update" ? peer.pushLocalFile(path) : peer.pushLocalDelete(path));
      peerRegistry.broadcastChange("owner", "peer", {
        type: "sync:change", peerId: "peer", files: [{ path, hash: hash(content), size: action === "update" ? Buffer.byteLength(content) : 0, action }],
      });
      // Local pushes share the mirror's serial queue, so this settles after the broadcast.
      await writeFile(join(home, "settled.txt"), String(Math.random()));
      await gateway.pushLocalFile("settled.txt");
    };
    return send;
  }
  const manifest = "apps/term/matrix.json";

  it("keeps the approval when a peer updates the manifest", async () => {
    const dir = await approved("term");
    const send = await synced();
    const next = JSON.stringify({ ...JSON.parse(await readFile(join(dir, "matrix.json"), "utf8")), name: "Edited" });
    await send(manifest, next, "update");
    expect(await readFile(join(dir, "matrix.json"), "utf8")).toBe(next);
    expect(await scopes("term")).toEqual(["terminal.control"]);
  });

  it("ends the approval when a peer deletes the manifest, so a later app in the directory has none", async () => {
    const dir = await approved("term");
    const binding = await bindingOf(home, "term");
    const content = await readFile(join(dir, "matrix.json"), "utf8");
    const send = await synced();
    await send(manifest, content, "delete");
    expect(await stored()).toEqual([]);
    await installApp(home, "term");
    // The same directory, so its identity alone would not tell the apps apart.
    expect(await bindingOf(home, "term")).toBe(binding);
    expect(await scopes("term")).toEqual([]);
  });

  it("ends the approval when a peer's manifest arrives where none is left", async () => {
    const dir = await approved("term");
    const content = await readFile(join(dir, "matrix.json"), "utf8");
    await rm(join(dir, "matrix.json"));
    const send = await synced();
    await mkdir(join(peerHome, "apps/term"), { recursive: true });
    await send(manifest, content, "update");
    expect(await readFile(join(dir, "matrix.json"), "utf8")).toBe(content);
    expect(await scopes("term")).toEqual([]);
  });
});
