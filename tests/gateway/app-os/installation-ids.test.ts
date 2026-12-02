import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppOsCallReply } from "@matrix-os/contracts/app-os";
import { invalidateAppIndexCache } from "../../../packages/gateway/src/app-runtime/app-index";
import { createAppOsGrantStore, type AppOsGrantStore } from "../../../packages/gateway/src/app-os/grant-store";
import { registerFileRoutes } from "../../../packages/gateway/src/server/file-routes";
import { createGateway, stubManagedEnv } from "./gateway";
import { bindingOf, createHome, installApp, removeHome } from "./helpers";

// Fault detected: a window or an open prompt of a removed app works for the app installed in its directory afterwards.
let home: string;
let store: AppOsGrantStore;
beforeEach(async () => { stubManagedEnv(); home = await createHome(); store = createAppOsGrantStore({ homePath: home }); });
afterEach(async () => { await store.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); await removeHome(home); });

const permissions = ["terminal.list", "terminal.control"];
const idsFile = () => join(home, "system/app-os-installations.json");

function open() {
  const { app, send, handle } = createGateway(home, { grants: store });
  registerFileRoutes(app, { homePath: home, appRemoval: store.removing });
  const post = async (path: string, body: object): Promise<AppOsCallReply> => await (await send("POST", path, body)).json() as AppOsCallReply;
  const code = (answer: AppOsCallReply) => answer.ok ? "ok" : answer.error.code;
  return {
    handle,
    describe: async (app = "term") => {
      const answer = await post("/api/app-os/call", { app, operation: "os.describe", input: {} });
      return answer.ok ? (answer.result as { installation?: string }).installation : undefined;
    },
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

  it("changes when the directory is moved away and back, also for an app inside it", async () => {
    await installApp(home, "lite", { dir: "tools/lite", permissions });
    const gateway = open();
    const first = (await gateway.describe("lite"))!;
    expect(await gateway.files("/api/files/rename", { from: "apps/tools", to: "kept" })).toBe(200);
    expect(await gateway.files("/api/files/rename", { from: "kept", to: "apps/tools" })).toBe(200);
    invalidateAppIndexCache();
    expect(await gateway.list(first, "lite")).toBe("conflict");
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

describe("the record of ended installations", () => {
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
