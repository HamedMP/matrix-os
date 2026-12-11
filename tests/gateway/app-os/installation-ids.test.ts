import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppOsCallReply } from "@matrix-os/contracts/app-os";
import { invalidateAppIndexCache } from "../../../packages/gateway/src/app-runtime/app-index";
import { createInstallationIds } from "../../../packages/gateway/src/app-os/installation-ids";
import { createAppOsGrantStore, type AppOsGrantStore } from "../../../packages/gateway/src/app-os/grant-store";
import { registerFileRoutes } from "../../../packages/gateway/src/server/file-routes";
import { createGateway, stubManagedEnv } from "./gateway";
import { bindingOf, createHome, installApp, removeHome } from "./helpers";

/** Runs after each read of a JSON file, before its content is used. */
const disk = vi.hoisted(() => ({ read: null as ((path: string) => Promise<void>) | null }));
vi.mock("../../../packages/gateway/src/bounded-json-file", async (original) => {
  const actual = await original<typeof import("../../../packages/gateway/src/bounded-json-file")>();
  return { ...actual, readBoundedJsonFileWithIdentity: async (...args: Parameters<typeof actual.readBoundedJsonFileWithIdentity>) => {
    const result = await actual.readBoundedJsonFileWithIdentity(...args);
    await disk.read?.(args[0]);
    return result;
  } };
});

/** The next read keeps what it got until the function this settles with is called. */
function pauseNextRead(): Promise<() => void> {
  return new Promise(entered => {
    disk.read = () => { disk.read = null; return new Promise<void>(resolve => { entered(resolve); }); };
  });
}

// Fault detected: a window or an open prompt of a removed app works for the app installed in its directory afterwards.
let home: string;
let store: AppOsGrantStore;
beforeEach(async () => { stubManagedEnv(); home = await createHome(); store = createAppOsGrantStore({ homePath: home }); });
afterEach(async () => { disk.read = null; await store.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); await removeHome(home); });

const permissions = ["terminal.list", "terminal.control"];
const idsFile = () => join(home, "system/app-os-installations.json");

function open() {
  const { app, send, handle } = createGateway(home, { grants: store });
  registerFileRoutes(app, { homePath: home, appRemoval: store.removing });
  const post = async (path: string, body: object): Promise<AppOsCallReply> => await (await send("POST", path, body)).json() as AppOsCallReply;
  const code = (answer: AppOsCallReply) => answer.ok ? "ok" : answer.error.code;
  const description = async (app = "term") => {
    const answer = await post("/api/app-os/call", { app, operation: "os.describe", input: {} });
    const { installation, name } = (answer.ok ? answer.result : {}) as { installation?: string; name?: string };
    return { installation, name };
  };
  return {
    handle, description,
    describe: async (app = "term") => (await description(app)).installation,
    list: async (installation: string, app = "term") =>
      code(await post("/api/app-os/call", { app, operation: "terminal.tabs.list", input: {}, installation })),
    approve: async (installation: string, app = "term") => code(await post("/api/app-grants", { app, scope: "terminal.control", installation })),
    files: async (path: string, body: object) => (await send("POST", path, body)).status,
  };
}
/** The directory itself stays, so nothing on disk but the manifest tells the two apps apart. */
async function installAnother(): Promise<string> {
  const before = await bindingOf(home, "term");
  await installApp(home, "term", { name: "Another", permissions });
  expect(await bindingOf(home, "term")).toBe(before);
  return before;
}

describe("the installation ID of a directory that gets another app", () => {
  it("changes for an open window and a pending prompt, without any approval, and stays changed after a restart", async () => {
    await installApp(home, "term", { permissions });
    const gateway = open();
    const first = (await gateway.describe())!;
    expect(await gateway.list(first)).toBe("ok");
    expect(await gateway.files("/api/files/delete", { path: "apps/term/matrix.json" })).toBe(200);
    await installAnother();
    expect(await gateway.list(first)).toBe("conflict");
    expect(await gateway.approve(first)).toBe("conflict");
    const second = (await gateway.describe())!;
    expect(second).not.toBe(first);
    expect(await gateway.approve(second)).toBe("ok");
    await store.close();
    store = createAppOsGrantStore({ homePath: home });
    const restarted = open();
    expect(await restarted.describe()).toBe(second);
    expect(await restarted.list(first)).toBe("conflict");
    // Each later removal counts too.
    expect(await restarted.files("/api/files/delete", { path: "apps/term/matrix.json" })).toBe(200);
    await installAnother();
    expect(new Set([first, second, await restarted.describe()]).size).toBe(3);
  });

  it("never comes with the name of the app before it, even when that app is replaced during the description", async () => {
    await installApp(home, "term", { name: "Old", permissions });
    const gateway = open();
    expect(await gateway.files("/api/files/delete", { path: "apps/term/matrix.json" })).toBe(200);
    await installApp(home, "term", { name: "Old", permissions });
    disk.read = async (path) => {
      if (path !== idsFile()) return;
      disk.read = null;
      expect(await gateway.files("/api/files/delete", { path: "apps/term/matrix.json" })).toBe(200);
      await installAnother();
    };
    const description = await gateway.description();
    expect(disk.read).toBeNull();
    expect(description).toEqual({ installation: await gateway.describe(), name: "Another" });
  });

  it("changes when the directory is moved away and back, also for an app inside it", async () => {
    await installApp(home, "lite", { dir: "tools/lite", permissions });
    const gateway = open();
    const first = (await gateway.describe("lite"))!;
    expect(await gateway.files("/api/files/rename", { from: "apps/tools", to: "kept" })).toBe(200);
    expect(await gateway.files("/api/files/rename", { from: "kept", to: "apps/tools" })).toBe(200);
    invalidateAppIndexCache();
    expect(await gateway.list(first, "lite")).toBe("conflict");
  });

  it("changes when the whole apps directory is moved away and back, for an app from before the start", async () => {
    await installApp(home, "term", { permissions });
    const first = (await open().describe())!;
    await store.close();
    store = createAppOsGrantStore({ homePath: home });
    const [apps, kept] = [join(home, "apps"), join(home, "kept")];
    await rename(join(apps, "term/matrix.json"), join(apps, "term/aside"));
    invalidateAppIndexCache();
    await store.recheck();
    await rename(join(apps, "term/aside"), join(apps, "term/matrix.json"));
    await store.removing(apps, () => rename(apps, kept), () => true);
    await rename(kept, apps);
    invalidateAppIndexCache();
    expect(await open().list(first)).toBe("conflict");
  });

  it("changes when the manifest is found missing for longer than the grace time, for an app from before the start", async () => {
    const dir = await installApp(home, "term", { permissions });
    const first = (await open().describe())!;
    await store.close();
    store = createAppOsGrantStore({ homePath: home });
    const gateway = open();
    // The start's own check sees the app; nothing has asked for it since.
    await store.recheck();
    await rm(join(dir, "matrix.json"));
    await store.recheck();
    await installAnother();
    expect(await gateway.list(first)).toBe("conflict");
  });

  describe("after a restart while its manifest was missing", () => {
    /** The app was there before the start and is not found by it. */
    async function restartedWithout(approve: boolean) {
      const dir = await installApp(home, "term", { permissions });
      const before = open();
      const first = (await before.describe())!;
      if (approve) expect(await before.approve(first)).toBe("ok");
      await store.close();
      await rm(join(dir, "matrix.json"));
      invalidateAppIndexCache();
      store = createAppOsGrantStore({ homePath: home });
      const gateway = open();
      await store.recheck();
      return { first, gateway, manifest: join(dir, "matrix.json") };
    }

    it("changes once the check confirmed that the approved app is gone", async () => {
      const { first, gateway } = await restartedWithout(true);
      await installAnother();
      expect(await gateway.list(first)).toBe("conflict");
    });

    it("changes when a peer's manifest is published there", async () => {
      const { first, gateway, manifest } = await restartedWithout(false);
      await store.creating(manifest, async confirm => { await confirm(); await installAnother(); }, () => true);
      expect(await gateway.list(first)).toBe("conflict");
    });

    it("changes when the app in it is moved away before anyone asked for it", async () => {
      const { first, gateway } = await restartedWithout(false);
      await installAnother();
      expect(await gateway.files("/api/files/rename", { from: "apps/term", to: "kept" })).toBe(200);
      expect(await gateway.files("/api/files/rename", { from: "kept", to: "apps/term" })).toBe(200);
      invalidateAppIndexCache();
      expect(await gateway.list(first)).toBe("conflict");
    });
  });

  it("stays the same for edits, rebuilds, a replaced manifest and one that is back at once", async () => {
    const dir = await installApp(home, "term", { permissions });
    const gateway = open();
    const first = (await gateway.describe())!;
    expect(await gateway.approve(first)).toBe("ok");
    await installApp(home, "term", { name: "Edited", permissions });
    await mkdir(join(dir, "dist"));
    await rm(join(dir, "dist"), { recursive: true });
    const manifest = join(dir, "matrix.json");
    const content = await readFile(manifest);
    await writeFile(`${manifest}.next`, content);
    await rename(`${manifest}.next`, manifest);
    await rm(manifest);
    const checked = store.recheck();
    await new Promise(resolve => setTimeout(resolve, 300));
    await writeFile(manifest, content);
    await checked;
    expect(await gateway.files("/api/files/delete", { path: "apps/term/matrix.json.gone" })).not.toBe(200);
    expect(await gateway.describe()).toBe(first);
    expect(await gateway.list(first)).toBe("ok");
    await expect(lstat(idsFile())).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("the old approvals of a renewed ID", () => {
  async function approvedTerm() {
    await installApp(home, "term", { permissions });
    const gateway = open();
    expect(await gateway.approve((await gateway.describe())!)).toBe("ok");
    return { identity: "term", binding: await bindingOf(home, "term") } as Parameters<typeof store.scopes>[0];
  }

  it("have ended before the check that found the app missing shows that ID", async () => {
    const term = await approvedTerm();
    const before = await store.installation(term);
    await writeFile(idsFile(), JSON.stringify({ version: 1, floor: 0, ended: [] }));
    await rm(join(home, "apps/term/matrix.json"));
    let seen: [string, string[]] | undefined;
    disk.read = async (path) => {
      if (path !== idsFile()) return;
      disk.read = null;
      seen = [await store.installation(term), await store.scopes(term)];
    };
    await store.recheck();
    expect(seen![0]).not.toBe(before);
    expect(seen![1]).toEqual([]);
  });

  it("have ended on disk before that ID is there, which is what a restart reads", async () => {
    await approvedTerm();
    const manifest = join(home, "apps/term/matrix.json");
    let resume = () => {};
    const paused = new Promise<void>(entered => {
      disk.read = (path) => new Promise<void>(resolve => {
        if (path !== join(home, "system/app-os-grants.json")) { resolve(); return; }
        disk.read = null;
        resume = resolve;
        entered();
      });
    });
    const removing = store.removing(manifest, () => rm(manifest), () => true);
    await paused;
    await new Promise(resolve => setTimeout(resolve, 50));
    const renewed = await lstat(idsFile()).then(() => true, () => false);
    resume();
    await removing;
    expect(renewed).toBe(false);
    expect((JSON.parse(await readFile(idsFile(), "utf8")) as { ended: unknown[] }).ended).toHaveLength(1);
  });
});

describe("the record of ended installations", () => {
  it.each([
    ["generation", (generation: number) => ({ floor: 0, ended: [{ binding: "1:1", generation }] })],
    ["floor", (generation: number) => ({ floor: generation, ended: [] })],
  ])("is read before an ID ends, so that its %s counts also after the clock went back", async (_name, record) => {
    const app = { identity: "term", binding: "1:1" };
    for (const bulk of [0, 300]) {
      await writeFile(idsFile(), JSON.stringify({ version: 1, ...record(Date.now() + 86_400_000) }));
      const before = await createInstallationIds(home).idOf(app);
      const restarted = createInstallationIds(home);
      await restarted.end([app.binding, ...Array.from({ length: bulk }, (_, index) => `2:${index}`)]);
      expect(await restarted.idOf(app)).not.toBe(before);
      expect(await createInstallationIds(home).idOf(app)).toBe(await restarted.idOf(app));
    }
  });

  it("holds endings of installed apps only", async () => {
    for (const path of ["projects/site", "apps/term/node_modules/lib", "apps"]) {
      await mkdir(join(home, path), { recursive: true });
      const manifest = join(home, path, "matrix.json");
      await store.creating(manifest, async confirm => { await confirm(); await writeFile(manifest, "{}"); }, () => true);
      await store.removing(manifest, () => rm(manifest), () => true);
    }
    await expect(lstat(idsFile())).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("never names an ended ID while the record is being written", async () => {
    const ids = createInstallationIds(home);
    const app = { identity: "term", binding: "1:1" };
    const first = await ids.idOf(app);
    await ids.idOf({ identity: "other", binding: "2:2" });
    await ids.end(["2:2"]);
    const resume = pauseNextRead();
    const named = ids.idOf(app);
    const release = await resume;
    await ids.end([app.binding]);
    release();
    expect(await named).not.toBe(first);
    expect(await named).toBe(await ids.idOf(app));
  });

  it("does not answer about a directory an app began to be put in during the read", async () => {
    const ids = createInstallationIds(home);
    await ids.idOf({ identity: "other", binding: "2:2" });
    await ids.end(["2:2"]);
    const resume = pauseNextRead();
    const named = ids.idOf({ identity: "term", binding: "1:1" });
    const release = await resume;
    const done = ids.hold(["1:1"]);
    release();
    await new Promise(resolve => setTimeout(resolve, 50));
    void ids.end(["1:1"]);
    done();
    expect(await named).toBe(await ids.idOf({ identity: "term", binding: "1:1" }));
  });

  it("never returns an ended approval while that is being written", async () => {
    await installApp(home, "term", { permissions });
    const gateway = open();
    expect(await gateway.approve((await gateway.describe())!)).toBe("ok");
    const term = { identity: "term", binding: await bindingOf(home, "term") } as Parameters<typeof store.scopes>[0];
    const resume = pauseNextRead();
    const scopes = store.scopes(term);
    const release = await resume;
    const manifest = join(home, "apps/term/matrix.json");
    await store.removing(manifest, () => rm(manifest), () => true);
    release();
    expect(await scopes).toEqual([]);
  });

  it("refuses everything that names an installation while it is malformed, and is left as it is", async () => {
    await installApp(home, "term", { permissions });
    const gateway = open();
    const first = (await gateway.describe())!;
    await writeFile(idsFile(), "{ broken");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await gateway.list(first)).toBe("unavailable");
    expect(await gateway.approve(first)).toBe("unavailable");
    expect(await gateway.describe()).toBeUndefined();
    expect(await gateway.files("/api/files/delete", { path: "apps/term/matrix.json" })).toBe(200);
    expect(await readFile(idsFile(), "utf8")).toBe("{ broken");
    // The removal is remembered until it can be written.
    await rm(idsFile());
    await installAnother();
    expect(await gateway.list(first)).toBe("conflict");
  });

  it("stays bounded, and an ID that drops out of it never comes back", async () => {
    await installApp(home, "term", { permissions });
    const gateway = open();
    const first = (await gateway.describe())!;
    await gateway.files("/api/files/delete", { path: "apps/term/matrix.json" });
    const record = JSON.parse(await readFile(idsFile(), "utf8")) as { ended: { generation: number }[] };
    const filler = Array.from({ length: 255 }, (_, index) => ({ binding: `1:${index + 1}`, generation: record.ended[0]!.generation + index + 1 }));
    await writeFile(idsFile(), JSON.stringify({ ...record, ended: [...record.ended, ...filler] }));
    await installApp(home, "other", { permissions });
    await gateway.describe("other");
    await gateway.files("/api/files/delete", { path: "apps/other/matrix.json" });
    const kept = JSON.parse(await readFile(idsFile(), "utf8")) as { ended: { binding: string }[] };
    expect(kept.ended.length).toBeLessThanOrEqual(256);
    expect(kept.ended.map(entry => entry.binding)).not.toContain(await bindingOf(home, "term"));
    await installAnother();
    expect(await gateway.list(first)).toBe("conflict");
  });
});
