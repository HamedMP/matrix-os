import { createHash } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateAppIndexCache } from "../../../packages/gateway/src/app-runtime/app-index";
import { registerAppOs } from "../../../packages/gateway/src/server/app-os-routes";
import { createAppOsGrantStore, type AppOsGrantStore } from "../../../packages/gateway/src/app-os/grant-store";
import { createInstallationLocator } from "../../../packages/gateway/src/app-os/installations";
import { registerAppManagementRoutes } from "../../../packages/gateway/src/server/app-management-routes";
import { registerFileRoutes } from "../../../packages/gateway/src/server/file-routes";
import { withOwnerFilePublishLock } from "../../../packages/gateway/src/owner-file-mutations";
import { createHomeMirror, type HomeMirror } from "../../../packages/gateway/src/sync/home-mirror";
import { createPeerRegistry } from "../../../packages/gateway/src/sync/ws-events";
import { createFakeManifestDb, createFakeR2 } from "../sync/fixtures/home-mirror-storage.js";
import { resolveEligibleApp } from "../../../packages/gateway/src/app-os/trust";
import { bindingOf, createHome, installApp, removeHome } from "./helpers";

const disk = vi.hoisted(() => ({ failGrants: false }));
vi.mock("../../../packages/gateway/src/state-ops", async importOriginal => {
  const actual = await importOriginal<typeof import("../../../packages/gateway/src/state-ops")>();
  return { ...actual, atomicWriteJson: async (path: string, value: unknown) => {
    if (disk.failGrants && path.endsWith("app-os-grants.json")) throw new Error("disk full");
    return actual.atomicWriteJson(path, value);
  } };
});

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
    await store.removing(join(dir, "matrix.json"), async () => true, done => done);
    warn.mockRestore();
    await writeFile(grants, content);
    expect(await store.scopes(term)).toEqual([]);
    await store.grant(async () => (await resolveEligibleApp(home, "other"))!, "agents.run");
    expect(await stored()).toEqual(["other"]);
  });

  it("keeps every ending of an approval when more apps were removed at once than it remembers", async () => {
    await approved("aaa", "tools/aaa");
    for (let index = 0; index < 300; index++) await installApp(home, `app-${index}`, { dir: `tools/app-${index}` });
    await approved("zzz", "tools/zzz");
    const removed = [(await resolveEligibleApp(home, "aaa"))!, (await resolveEligibleApp(home, "zzz"))!];
    const grants = join(home, "system/app-os-grants.json");
    const content = await readFile(grants, "utf8");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await store.removing(join(home, "apps/tools"), async () => { await writeFile(grants, "{ broken"); }, () => true);
    warn.mockRestore();
    await writeFile(grants, content);
    for (const app of removed) expect(await store.scopes(app)).toEqual([]);
    expect(await stored()).toEqual([]);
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
  async function synced(appManifests: Pick<AppOsGrantStore, "removing" | "creating"> = store) {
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
    const gateway = await make(home, "gateway", { peerRegistry, appManifests });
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

  it("ends nothing when the peer's manifest was not published, because the app was back first", async () => {
    const dir = await approved("term");
    const path = join(dir, "matrix.json");
    const content = await readFile(path, "utf8");
    const term = (await resolveEligibleApp(home, "term"))!;
    const id = await store.installation(term);
    await rm(path);
    let before: Promise<string[]> | undefined;
    let during: string | undefined;
    const send = await synced({ removing: store.removing, creating: (target, publish, published) => store.creating(target, async confirm => {
      before = stored();
      await before;
      // Another writer restores the app after the mirror saw it missing. The mirror waits for it, and nobody for the mirror.
      const [locked, unlock] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const writing = withOwnerFilePublishLock(home, path, () => { locked.resolve(); return unlock.promise; });
      await locked.promise;
      const publishing = publish(confirm);
      await new Promise(resolve => setTimeout(resolve, 50));
      during = await store.installation(term);
      await writeFile(path, content);
      unlock.resolve();
      await writing;
      return publishing;
    }, published) });
    await mkdir(join(peerHome, "apps/term"), { recursive: true });
    await send(manifest, content.replace("term", "peer"), "update");
    expect(await before).toEqual(["term"]);
    // Its window may ask at any time: the ID it got is the one that stays.
    expect(during).toBe(id);
    expect(await readFile(path, "utf8")).toBe(content);
    expect(await scopes("term")).toEqual(["terminal.control"]);
    expect(await store.installation((await resolveEligibleApp(home, "term"))!)).toBe(id);
  });

  it("gives the created app neither the old ID nor the old approvals from its first moment", async () => {
    const dir = await approved("term");
    const path = join(dir, "matrix.json");
    const content = await readFile(path, "utf8");
    const term = (await resolveEligibleApp(home, "term"))!;
    const id = await store.installation(term);
    await rm(path);
    let seen: Promise<[string[], string]> | undefined;
    const send = await synced({ removing: store.removing, creating: (target, publish, published) => store.creating(target, async confirm => {
      const result = await publish(confirm);
      seen = Promise.all([store.scopes(term), store.installation(term)]);
      return result;
    }, published) });
    await mkdir(join(peerHome, "apps/term"), { recursive: true });
    await send(manifest, content, "update");
    const [scopesThen, idThen] = await seen!;
    expect(scopesThen).toEqual([]);
    expect(idThen).not.toBe(id);
    expect(await store.installation(term)).toBe(idThen);
  });

  it("answers only once the outcome is known, and as before when the file could not be put in place", async () => {
    const dir = await approved("term");
    const path = join(dir, "matrix.json");
    const term = (await resolveEligibleApp(home, "term"))!;
    const id = await store.installation(term);
    await rename(path, join(dir, "aside"));
    let asked: Promise<[string[], string]> | undefined;
    let answered = false;
    await expect(store.creating(path, async confirm => {
      await confirm();
      asked = Promise.all([store.scopes(term), store.installation(term)]);
      void asked.then(() => { answered = true; });
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(answered).toBe(false);
      throw new Error("disk full");
    }, () => false)).rejects.toThrow("disk full");
    await rename(join(dir, "aside"), path);
    expect(await asked).toEqual([["terminal.control"], id]);
  });
});

describe("an ending whose approvals could not be written", () => {
  it("still holds after a restart, and a new approval counts", async () => {
    const dir = await approved("term");
    const manifest = join(dir, "matrix.json");
    const content = await readFile(manifest, "utf8");
    disk.failGrants = true;
    try { await store.removing(manifest, () => rm(manifest), () => true); }
    finally { disk.failGrants = false; }
    await writeFile(manifest, content);
    await store.close();
    store = createAppOsGrantStore({ homePath: home });
    invalidateAppIndexCache();
    expect(await scopes("term")).toEqual([]);
    expect(await stored()).toEqual([]);
    await store.grant(async () => (await resolveEligibleApp(home, "term"))!, "agents.run");
    await store.close();
    store = createAppOsGrantStore({ homePath: home });
    expect(await scopes("term")).toEqual(["agents.run"]);
  });

  async function restarted(): Promise<void> {
    await store.close();
    store = createAppOsGrantStore({ homePath: home });
    invalidateAppIndexCache();
  }

  it("still holds when later removals shorten the record, and other approvals stay", async () => {
    const dir = await approved("term");
    await approved("other");
    const manifest = join(dir, "matrix.json");
    const content = await readFile(manifest, "utf8");
    disk.failGrants = true;
    try { await store.removing(manifest, () => rm(manifest), () => true); }
    finally { disk.failGrants = false; }
    await writeFile(manifest, content);
    const file = join(home, "system/app-os-installations.json");
    const record = JSON.parse(await readFile(file, "utf8")) as { ended: { binding: string; generation: number }[] };
    const [first] = record.ended;
    // As many later endings as the record holds.
    for (let index = 1; record.ended.length < 256; index++) record.ended.push({ binding: `9:${index}`, generation: first!.generation + index });
    await writeFile(file, JSON.stringify(record));
    await restarted();
    const last = await installApp(home, "last");
    await store.removing(last, () => rm(last, { recursive: true }), () => true);
    const after = JSON.parse(await readFile(file, "utf8")) as typeof record;
    expect(after.ended.length).toBeLessThan(256);
    await restarted();
    expect(await scopes("term")).toEqual([]);
    expect(await scopes("other")).toEqual(["terminal.control"]);
  });

  it("still holds after a restart when more apps were removed at once than the record holds", async () => {
    const dir = await approved("aaa", "tools/aaa");
    await approved("other");
    for (let index = 0; index < 300; index++) await installApp(home, `app-${index}`, { dir: `tools/app-${index}` });
    const manifest = join(dir, "matrix.json");
    const content = await readFile(manifest, "utf8");
    disk.failGrants = true;
    try { await store.removing(join(home, "apps/tools"), () => rm(manifest), () => true); }
    finally { disk.failGrants = false; }
    await writeFile(manifest, content);
    await restarted();
    expect(await scopes("aaa")).toEqual([]);
    expect(await scopes("other")).toEqual(["terminal.control"]);
  });

  /** Every app under `apps/tools` is removed. This one is back afterwards, in the directory it had. */
  async function removeTools(app: string): Promise<void> {
    const manifest = join(home, `apps/tools/${app}/matrix.json`);
    const content = await readFile(manifest, "utf8");
    await store.removing(join(home, "apps/tools"), () => rm(manifest), () => true);
    await writeFile(manifest, content);
  }

  it("still holds after a restart when as many approved apps as fit were removed with others", async () => {
    await approved("first", "tools/first");
    const grants = join(home, "system/app-os-grants.json");
    const file = JSON.parse(await readFile(grants, "utf8")) as { apps: { app: string; binding: string; scopes: string[] }[] };
    for (let index = 1; index < 256; index++) {
      await installApp(home, `app-${index}`, { dir: `tools/app-${index}` });
      file.apps.push({ app: `tools/app-${index}`, binding: await bindingOf(home, `tools/app-${index}`), scopes: ["agents.run"] });
    }
    await writeFile(grants, JSON.stringify(file));
    for (let index = 0; index < 40; index++) await installApp(home, `zzz-${index}`, { dir: `tools/zzz-${index}` });
    await restarted();
    expect(await stored()).toHaveLength(256);
    disk.failGrants = true;
    try { await removeTools("first"); }
    finally { disk.failGrants = false; }
    await restarted();
    expect(await scopes("first")).toEqual([]);
    expect(await stored()).toEqual([]);
  });

  it("ends every earlier approval when it is unknown which ones the removed apps had, and a new one counts", async () => {
    await approved("aaa", "tools/aaa");
    await approved("other");
    for (let index = 0; index < 300; index++) await installApp(home, `app-${index}`, { dir: `tools/app-${index}` });
    const grants = join(home, "system/app-os-grants.json");
    const content = await readFile(grants, "utf8");
    await restarted();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await writeFile(grants, "{ broken");
    await removeTools("aaa");
    warn.mockRestore();
    await restarted();
    await writeFile(grants, content);
    expect(await scopes("aaa")).toEqual([]);
    expect(await stored()).toEqual([]);
    await store.grant(async () => (await resolveEligibleApp(home, "other"))!, "agents.run");
    await restarted();
    expect(await scopes("other")).toEqual(["agents.run"]);
  });
});

describe("a file that only looks like the manifest", () => {
  const other = "apps/term/MATRIX.JSON";

  it("ends nothing when it is created or removed on a disk that keeps case", async () => {
    const dir = await approved("term");
    const id = await store.installation((await resolveEligibleApp(home, "term"))!);
    await store.creating(join(home, other), () => writeFile(join(home, other), "{}"), () => true);
    expect(await readFile(join(dir, "matrix.json"), "utf8")).not.toBe("{}");
    await store.removing(join(home, other), () => rm(join(home, other)), () => true);
    expect(await scopes("term")).toEqual(["terminal.control"]);
    expect(await store.installation((await resolveEligibleApp(home, "term"))!)).toBe(id);
    // Nor when it arrives while the manifest is missing for a moment.
    const manifest = join(dir, "matrix.json");
    await rename(manifest, join(dir, "aside"));
    await store.creating(join(home, other), () => writeFile(join(home, other), "{}"), () => true);
    await rename(join(dir, "aside"), manifest);
    expect(await scopes("term")).toEqual(["terminal.control"]);
  });

  it("counts as the manifest while both names are one file", async () => {
    const dir = await approved("term");
    // Stands in for a disk that ignores case.
    await link(join(dir, "matrix.json"), join(home, other));
    await store.removing(join(home, other), async () => { await rm(join(home, other)); await rm(join(dir, "matrix.json")); }, () => true);
    expect(await stored()).toEqual([]);
  });
});

describe("the activity log", () => {
  const lines = async () => (await readFile(join(home, "system/activity.log"), "utf8")).trim().split("\n")
    .map(line => line.replace(/^\[[\d:.TZ-]+\] /, ""));

  it("records what was committed, with who or what caused it, and nothing that was refused", async () => {
    const decided = (slug: string, scope: "terminal.control" | "agents.run") =>
      store.grant(async () => (await resolveEligibleApp(home, slug))!, scope, "user_1");
    for (const slug of ["term", "gone", "synced"]) await installApp(home, slug);
    await decided("term", "terminal.control");
    await decided("term", "terminal.control");
    await decided("term", "agents.run");
    await expect(store.grant(async () => { throw new Error("refused"); }, "agents.run", "user_1")).rejects.toThrow();
    await store.revoke("term", "agents.run", "user_1\n[forged] line");
    await store.revoke("term", "agents.run", "user_1");
    await decided("gone", "agents.run");
    await decided("synced", "agents.run");
    await store.removing(join(home, "apps/term"), () => rm(join(home, "apps/term"), { recursive: true }), () => true);
    await store.removing(join(home, "apps/synced/matrix.json"), () => rm(join(home, "apps/synced/matrix.json")), () => true, "synced");
    await rm(join(home, "apps/gone"), { recursive: true });
    await store.recheck();
    const entry = (action: string, app: string, scope: string, source: string) =>
      `[security] App approval ${action}: app=${app} scope=${scope} source=${source}`;
    expect(await lines()).toEqual([
      entry("granted", "term", "terminal.control", "owner:user_1"),
      entry("granted", "term", "agents.run", "owner:user_1"),
      entry("revoked", "term", "agents.run", "owner:user_1__forged__line"),
      entry("granted", "gone", "agents.run", "owner:user_1"),
      entry("granted", "synced", "agents.run", "owner:user_1"),
      entry("ended", "term", "terminal.control", "removed"),
      entry("ended", "synced", "agents.run", "synced"),
      entry("ended", "gone", "agents.run", "missing"),
    ]);
  });

  it("does not undo a committed change when it cannot be written", async () => {
    await installApp(home, "term");
    await mkdir(join(home, "system/activity.log"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await store.grant(async () => (await resolveEligibleApp(home, "term"))!, "agents.run", "user_1");
    expect(warn).toHaveBeenCalledWith("[app-os] approval change not in the activity log", expect.anything());
    warn.mockRestore();
    expect(await scopes("term")).toEqual(["agents.run"]);
  });
});
