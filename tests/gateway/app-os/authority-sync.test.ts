import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, link, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APPROVALS_AUTHORITY_FILES } from "../../../packages/gateway/src/app-os/authority";
import { createHomeMirror, type HomeMirror } from "../../../packages/gateway/src/sync/home-mirror";
import { HomeMirrorState } from "../../../packages/gateway/src/sync/home-mirror-state";
import { readManifest, writeManifest } from "../../../packages/gateway/src/sync/manifest";
import { buildFileKey } from "../../../packages/gateway/src/sync/r2-client";
import { resolveSyncScope } from "../../../packages/gateway/src/sync/runtime-scope";
import { createPeerRegistry } from "../../../packages/gateway/src/sync/ws-events";
import { createFakeManifestDb, createFakeR2 } from "../sync/fixtures/home-mirror-storage.js";
import { createHome, removeHome } from "./helpers";

// Fault detected: another computer's copy approves or revokes apps here, or this computer's approvals leave it.
const FILES = ["system/app-os-grants.json", "system/app-os-installations.json"];
const LOCAL = "{\"local\":true}";
const REMOTE = "{\"remote\":true}";
const scope = resolveSyncScope({ ownerId: "owner" });
let home: string;
let mirror: HomeMirror;
let r2: ReturnType<typeof createFakeR2>;
let db: ReturnType<typeof createFakeManifestDb>;
let registry: ReturnType<typeof createPeerRegistry>;
beforeEach(async () => {
  home = await createHome();
  [r2, db, registry] = [createFakeR2(), createFakeManifestDb(), createPeerRegistry()];
  mirror = createHomeMirror({
    homeRoot: home, peerId: "gateway", userId: "owner", r2, manifestDb: db, peerRegistry: registry, watchLocalChanges: false, logger: { info() {}, error() {} },
  });
});
afterEach(async () => { await mirror.stop(); await removeHome(home); });

const hash = `sha256:${createHash("sha256").update(REMOTE).digest("hex")}`;
const size = Buffer.byteLength(REMOTE);
const synced = async () => (await readManifest({ r2, db }, scope)).manifest.files;
async function broadcast(path: string, action: "update" | "delete"): Promise<void> {
  registry.broadcastChange("owner", "peer", { type: "sync:change", peerId: "peer", manifestVersion: 1, files: [{ path, hash, size, action }] });
  // Shares the mirror's serial queue, so this settles after the broadcast.
  await writeFile(join(home, "settled.txt"), String(Math.random()));
  await mirror.pushLocalFile("settled.txt");
}
const missing = async (path: string) => { try { await access(join(home, path)); return false; } catch (error: unknown) {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
  throw error;
} };

describe("home sync of the approvals authority", () => {
  it("never publishes it, whatever the owner's sync rules say, also under a linked name", async () => {
    await writeFile(join(home, ".syncignore"), FILES.map(file => `!${file}`).join("\n"));
    for (const file of FILES) await writeFile(join(home, file), LOCAL);
    await writeFile(join(home, "system/theme.json"), "{}");
    await link(join(home, FILES[0]!), join(home, "copy.json"));
    await symlink(join(home, "system"), join(home, "alias"));
    await mirror.start();
    for (const path of [...FILES, "copy.json", "alias/app-os-grants.json"]) await mirror.pushLocalFile(path);
    const paths = Object.keys(await synced());
    expect(paths).toContain("system/theme.json");
    expect(paths.filter(path => path.includes("app-os") || path === "copy.json")).toEqual([]);
  });

  it("applies no change or deletion of it from a peer, in any spelling, and leaves copies already synced alone", async () => {
    const entry = { hash, size, mtime: 1, peerId: "peer", version: 1 };
    for (const file of [...FILES, "notes.txt"]) await r2.putObject(buildFileKey(scope, file), REMOTE);
    await writeManifest({ r2, db }, scope, { version: 2, files: Object.fromEntries([...FILES, "notes.txt"].map(file => [file, entry])) }, 1);
    await mirror.start();
    expect(await readFile(join(home, "notes.txt"), "utf8")).toBe(REMOTE);
    for (const file of FILES) expect([file, await missing(file)]).toEqual([file, true]);
    expect(Object.entries(await synced()).filter(([path, file]) => FILES.includes(path) && !file.deleted)).toHaveLength(2);

    await symlink(join(home, "system"), join(home, "alias"));
    const spellings = [...FILES, "system/./app-os-grants.json", "system//app-os-grants.json", "System/App-OS-Grants.json", "alias/app-os-grants.json"];
    for (const path of spellings) {
      await r2.putObject(buildFileKey(scope, path.replace("/./", "/").replace("//", "/")), REMOTE);
      await broadcast(path, "update");
    }
    for (const path of [...FILES, "System/App-OS-Grants.json"]) expect([path, await missing(path)]).toEqual([path, true]);
  });

  it("lets no peer create anything at or under its place, under another name either, and still starts", async () => {
    await symlink(join(home, "system"), join(home, "alias"));
    const entry = { hash, size, mtime: 1, peerId: "peer", version: 1 };
    const paths = [...FILES.map(file => `${file}/x.json`), "System/App-OS-Grants.json/a/b.json", "alias/app-os-grants.json/x.json"];
    for (const path of paths) await r2.putObject(buildFileKey(scope, path), REMOTE);
    await writeManifest({ r2, db }, scope, { version: 2, files: Object.fromEntries(paths.map(path => [path, entry])) }, 1);
    await mirror.start();
    for (const path of paths) await broadcast(path, "update");
    for (const path of [...FILES, "System/App-OS-Grants.json"]) expect([path, await missing(path)]).toEqual([path, true]);
    // The same with the file in place.
    await mirror.stop();
    await writeFile(join(home, FILES[0]!), LOCAL);
    await mirror.start();
    expect(await readFile(join(home, FILES[0]!), "utf8")).toBe(LOCAL);
  });

  it("keeps it when a peer deletes the copy that was synced before this rule, and publishes no deletion of that copy", async () => {
    // What a mirror without the rule left behind: the same bytes here and there, and a record of that.
    const paths = [...FILES, "alias/app-os-grants.json"];
    const state = new HomeMirrorState(home, () => undefined);
    await state.load();
    for (const path of paths) await state.remember(path, hash);
    state.close();
    for (const file of FILES) await writeFile(join(home, file), REMOTE);
    await symlink(join(home, "system"), join(home, "alias"));
    const entry = { hash, size, mtime: 1, peerId: "peer", version: 1 };
    await writeManifest({ r2, db }, scope, { version: 2, files: Object.fromEntries(FILES.map(file => [file, entry])) }, 1);
    await mirror.start();
    for (const path of paths) await broadcast(path, "delete");
    for (const file of FILES) expect(await readFile(join(home, file), "utf8")).toBe(REMOTE);
    for (const file of FILES) { await rm(join(home, file)); await mirror.pushLocalDelete(file); }
    for (const file of FILES) expect((await synced())[file]).toMatchObject(entry);
  });

  it("still syncs a file of the same name elsewhere", async () => {
    await mkdir(join(home, "docs/system"), { recursive: true });
    await writeFile(join(home, "docs/app-os-grants.json"), LOCAL);
    await writeFile(join(home, "docs/system/app-os-grants.json"), LOCAL);
    await mirror.start();
    expect(Object.keys(await synced()).sort()).toEqual(["docs/app-os-grants.json", "docs/system/app-os-grants.json"]);
  });
});

it("the home template keeps it out of `git add -A`, and upgrades bring that to untouched homes", async () => {
  const template = new URL("../../../home/", import.meta.url);
  await copyFile(new URL(".gitignore", template), join(home, ".gitignore"));
  for (const file of [...APPROVALS_AUTHORITY_FILES, "system/theme.json", "docs.json"]) await writeFile(join(home, file), LOCAL);
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: home, encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
  git("init", "-q");
  git("add", "-A");
  expect(git("ls-files").trim().split("\n")).toEqual([".gitignore", "docs.json", "system/theme.json"]);
  // An upgrade replaces an untouched file only when its hash in the manifest changed.
  const manifest = JSON.parse(await readFile(new URL(".template-manifest.json", template), "utf8")) as Record<string, string>;
  expect(manifest[".gitignore"]).toBe(createHash("sha256").update(await readFile(join(home, ".gitignore"))).digest("hex"));
});
