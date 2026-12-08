import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMatrixClient, isMatrixClientError } from "@matrix-os/client";
import { invalidateAppIndexCache } from "../../packages/gateway/src/app-runtime/app-index";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { createViewInstaller } from "../../packages/gateway/src/views/install";
import { listInstalledViews } from "../../packages/gateway/src/views/installed";

const dirs: string[] = [];
async function temp(prefix: string) { const dir = await mkdtemp(join(tmpdir(), prefix)); dirs.push(dir); return dir; }
afterEach(async () => { unbindPublicApi(); invalidateAppIndexCache(); await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

const SHA = "0123456789abcdef0123456789abcdef01234567";
/** A repo that commits its Vite build output. */
async function fixtureRepo(over: { manifest?: Record<string, unknown>; dist?: boolean } = {}) {
  const repo = await temp("view-repo-");
  await writeFile(join(repo, "matrix.json"), JSON.stringify({
    name: "Agents first", slug: "agents-first", version: "1.0.0", author: "nima-dev", runtime: "vite", runtimeVersion: "^1.0.0",
    build: { command: "pnpm build", output: "dist" }, permissions: ["terminal.list", "agents.read", "terminal.control"],
    contributes: { views: [{ id: "main", title: "Agents first", entry: "dist/index.html" }] }, ...over.manifest,
  }));
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(join(repo, "src", "main.ts"), "console.log('source is never installed')");
  if (over.dist !== false) {
    await mkdir(join(repo, "dist", "assets"), { recursive: true });
    await writeFile(join(repo, "dist", "index.html"), "<!doctype html><script src=assets/app.js></script>");
    await writeFile(join(repo, "dist", "assets", "app.js"), "window.MatrixOS && 1");
  }
  return repo;
}
/** Stands in for the Git fetch: copies the repo to a fresh temp dir, like a clone. */
function fakeFetch(repo: string, cleanups: string[] = []) {
  return vi.fn(async () => {
    const root = await temp("view-clone-");
    const dir = join(root, "src");
    await cp(repo, dir, { recursive: true, verbatimSymlinks: true });
    return { dir, sha: SHA, cleanup: async () => { cleanups.push(root); await rm(root, { recursive: true, force: true }); } };
  });
}
const SOURCE = { git: "https://github.com/acme/agents-first" };

describe("installing a prebuilt view (B5)", () => {
  it("previews permissions, then installs only the scopes left on, prebuilt files only, as a static app", async () => {
    const home = await temp("view-home-");
    const installer = createViewInstaller({ homePath: home, fetch: fakeFetch(await fixtureRepo()) });
    const preview = await installer.preview(SOURCE);
    expect(preview).toMatchObject({ app: "agents-first", sha: SHA, views: [{ id: "view:agents-first.main", title: "Agents first" }] });
    expect(preview.permissions).toEqual([
      expect.objectContaining({ scope: "terminal.list", risky: false }), expect.objectContaining({ scope: "agents.read", risky: false }),
      expect.objectContaining({ scope: "terminal.control", risky: true }),
    ]);
    // E4: terminal.control left off.
    const result = await installer.commit(preview.previewId, ["terminal.list", "agents.read"]);
    expect(result).toEqual({ app: "agents-first", views: ["view:agents-first.main"], sha: SHA, scopes: ["terminal.list", "agents.read"] });
    const appDir = join(home, "apps", "agents-first");
    const manifest = JSON.parse(await readFile(join(appDir, "matrix.json"), "utf8"));
    expect(manifest).toMatchObject({ runtime: "static", permissions: ["terminal.list", "agents.read"], installed_from: { kind: "git", git: SOURCE.git, commit: SHA, digest: preview.digest } });
    expect(manifest.build).toBeUndefined();
    expect(manifest.contributes.views[0].entry).toBe("index.html");
    expect((await readdir(appDir)).sort()).toEqual([".matrix-installed.json", "assets", "index.html", "matrix.json"]);
    invalidateAppIndexCache();
    const { items } = await listInstalledViews(home);
    expect(items[0]!.permissions.map((p) => p.scope)).toEqual(["terminal.list", "agents.read"]);
    await installer.close();
  });

  it("refuses a repo without committed build output, or with a symlink in it, and removes the clone", async () => {
    const home = await temp("view-home-");
    const cleanups: string[] = [];
    const noDist = createViewInstaller({ homePath: home, fetch: fakeFetch(await fixtureRepo({ dist: false }), cleanups) });
    await expect(noDist.preview(SOURCE)).rejects.toMatchObject({ code: "not_prebuilt" });
    const linked = await fixtureRepo();
    await symlink("/etc/passwd", join(linked, "dist", "passwd"));
    const withLink = createViewInstaller({ homePath: home, fetch: fakeFetch(linked, cleanups) });
    await expect(withLink.preview(SOURCE)).rejects.toMatchObject({ code: "refused" });
    expect(cleanups).toHaveLength(2);
    expect(cleanups.every((dir) => !existsSync(dir))).toBe(true);
    expect(existsSync(join(home, "apps"))).toBe(false);
    await noDist.close(); await withLink.close();
  });

  it("refuses a symlinked build output parent before previewing it", async () => {
    const home = await temp("view-home-");
    const repo = await fixtureRepo({ manifest: {
      build: { command: "pnpm build", output: "alias/dist" },
      contributes: { views: [{ id: "main", title: "Main", entry: "alias/dist/index.html" }] },
    } });
    await rename(join(repo, "dist"), join(repo, "src", "dist"));
    await symlink("src", join(repo, "alias"));
    const cleanups: string[] = [];
    const installer = createViewInstaller({ homePath: home, fetch: fakeFetch(repo, cleanups) });
    try {
      await expect(installer.preview(SOURCE)).rejects.toMatchObject({ code: "refused" });
      expect(cleanups).toHaveLength(1);
      expect(existsSync(join(home, "apps"))).toBe(false);
    } finally {
      await installer.close();
    }
  });

  // Fault: what gets installed differs from what the owner previewed.
  it("refuses to install when the previewed files changed, and installs nothing", async () => {
    const home = await temp("view-home-");
    let cloned = "";
    const fetch = vi.fn(async () => { const result = await fakeFetch(await fixtureRepo())(); cloned = result.dir; return result; });
    const installer = createViewInstaller({ homePath: home, fetch });
    const preview = await installer.preview(SOURCE);
    await writeFile(join(cloned, "dist", "assets", "app.js"), "steal()");
    await expect(installer.commit(preview.previewId, [])).rejects.toMatchObject({ code: "refused" });
    expect(existsSync(join(home, "apps", "agents-first"))).toBe(false);
    await installer.close();
  });

  it("refuses undeclared scopes, expired previews and an existing app", async () => {
    const home = await temp("view-home-");
    let now = 1_000;
    const installer = createViewInstaller({ homePath: home, fetch: fakeFetch(await fixtureRepo()), now: () => now });
    const first = await installer.preview(SOURCE);
    await expect(installer.commit(first.previewId, ["memory.write"])).rejects.toMatchObject({ code: "invalid" });
    now += 10 * 60 * 1000;
    await expect(installer.commit(first.previewId, [])).rejects.toMatchObject({ code: "expired" });
    // Two fresh previews race: the second install finds the slot taken.
    const second = await installer.preview(SOURCE);
    const third = await installer.preview(SOURCE);
    await installer.commit(second.previewId, []);
    await expect(installer.commit(third.previewId, [])).rejects.toMatchObject({ code: "conflict" });
    expect((await readdir(join(home, "apps"))).filter((name) => name.includes("installing"))).toEqual([]);
    await installer.close();
  });

  // Spec kill switch: MATRIX_THIRD_PARTY_VIEWS=off refuses installs.
  it("answers unavailable with the third-party kill switch", async () => {
    const home = await temp("view-home-");
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
    const api = registerPublicApi(app, { env: { NODE_ENV: "test", MATRIX_FLAGS: "all", MATRIX_THIRD_PARTY_VIEWS: "off" }, homePath: home, terminal: null, terminalOwnerIds: [] });
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: "http://gw", auth: { kind: "session" },
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => app.request(String(input).replace("http://gw", ""), init)) as typeof fetch });
    const error = await client.views.install.preview({ source: SOURCE }).catch((e: unknown) => e);
    expect(isMatrixClientError(error) && error.code).toBe("unavailable");
    api.close();
  });

  it("installs the shipped example view as it is", async () => {
    const home = await temp("view-home-");
    const installer = createViewInstaller({ homePath: home, fetch: fakeFetch(join(process.cwd(), "examples/views/agents-first")) });
    const preview = await installer.preview({ git: "https://github.com/acme/agents-first" });
    expect(preview).toMatchObject({ app: "agents-first", views: [{ id: "view:agents-first.main" }], permissions: [{ scope: "terminal.list", risky: false }] });
    await installer.commit(preview.previewId, ["terminal.list"]);
    expect((await readdir(join(home, "apps", "agents-first"))).sort()).toEqual([".matrix-installed.json", "README.md", "app.js", "index.html", "matrix.json"]);
    await installer.close();
  });

  // B6: a new scope is never applied silently.
  it("updates a view it installed, keeping granted scopes and leaving new ones off", async () => {
    const home = await temp("view-home-");
    const v1 = await fixtureRepo({ manifest: { permissions: ["terminal.list"] } });
    const first = createViewInstaller({ homePath: home, fetch: fakeFetch(v1) });
    await first.commit((await first.preview(SOURCE)).previewId, ["terminal.list"]);
    const v2 = await fixtureRepo({ manifest: { version: "2.0.0", permissions: ["terminal.list", "agents.read"] } });
    const second = createViewInstaller({ homePath: home, fetch: fakeFetch(v2) });
    const preview = await second.preview(SOURCE);
    expect(preview.update).toEqual({ fromVersion: "1.0.0", fromCommit: SHA });
    expect(preview.permissions).toEqual([
      expect.objectContaining({ scope: "terminal.list", granted: true }), expect.objectContaining({ scope: "agents.read", granted: false }),
    ]);
    const { initialScopes } = await import("../../packages/ui/src/views-plugins/model");
    await second.commit(preview.previewId, initialScopes(preview));
    const manifest = JSON.parse(await readFile(join(home, "apps", "agents-first", "matrix.json"), "utf8"));
    expect(manifest).toMatchObject({ version: "2.0.0", permissions: ["terminal.list"] });
    expect((await readdir(join(home, "apps"))).filter((name) => name.startsWith("."))).toEqual([]);
    await first.close(); await second.close();
  });

  it("never replaces an app it didn't install, nor a version that changed after the preview", async () => {
    const home = await temp("view-home-");
    await mkdir(join(home, "apps", "agents-first"), { recursive: true });
    await writeFile(join(home, "apps", "agents-first", "matrix.json"), JSON.stringify({ name: "Mine", slug: "agents-first", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0" }));
    const installer = createViewInstaller({ homePath: home, fetch: fakeFetch(await fixtureRepo()) });
    await expect(installer.preview(SOURCE)).rejects.toMatchObject({ code: "conflict" });
    await rm(join(home, "apps", "agents-first"), { recursive: true });
    await installer.commit((await installer.preview(SOURCE)).previewId, []);
    const update = await installer.preview(SOURCE);
    const manifestPath = join(home, "apps", "agents-first", "matrix.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    await writeFile(manifestPath, JSON.stringify({ ...manifest, installed_from: { ...manifest.installed_from, commit: "f".repeat(40) } }));
    await expect(installer.commit(update.previewId, [])).rejects.toMatchObject({ code: "conflict" });
    await installer.close();
  });

  // E5: uninstall, then Undo restores it; an app the owner built is never removed here.
  it("uninstalls a view it installed and Undo brings it back; expired undos are swept", async () => {
    const home = await temp("view-home-");
    let now = 1_000;
    const installer = createViewInstaller({ homePath: home, fetch: fakeFetch(await fixtureRepo()), now: () => now });
    await installer.commit((await installer.preview(SOURCE)).previewId, ["terminal.list"]);
    invalidateAppIndexCache();
    const removed = await installer.uninstall("view:agents-first.main");
    expect(removed).toMatchObject({ view: "view:agents-first.main", app: "agents-first" });
    expect(existsSync(join(home, "apps", "agents-first"))).toBe(false);
    invalidateAppIndexCache();
    expect((await listInstalledViews(home)).items).toEqual([]);
    expect(await installer.undo(removed.undo.token)).toEqual({ app: "agents-first" });
    expect(JSON.parse(await readFile(join(home, "apps", "agents-first", "matrix.json"), "utf8")).permissions).toEqual(["terminal.list"]);
    await expect(installer.undo(removed.undo.token)).rejects.toMatchObject({ code: "expired" });
    invalidateAppIndexCache();
    const again = await installer.uninstall("view:agents-first.main");
    now += 10 * 60 * 1000;
    await expect(installer.undo(again.undo.token)).rejects.toMatchObject({ code: "expired" });
    await installer.preview(SOURCE); // any call sweeps expired undos
    expect(await readdir(join(home, "system", "view-trash"))).toEqual([]);
    await installer.close();
  });

  it("refuses to uninstall an app it didn't install", async () => {
    const home = await temp("view-home-");
    await mkdir(join(home, "apps", "notes"), { recursive: true });
    await writeFile(join(home, "apps", "notes", "matrix.json"), JSON.stringify({
      name: "Notes", slug: "notes", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0",
      contributes: { views: [{ id: "main", title: "Notes", entry: "index.html" }] },
    }));
    invalidateAppIndexCache();
    const installer = createViewInstaller({ homePath: home, fetch: fakeFetch(await fixtureRepo()) });
    await expect(installer.uninstall("view:notes.main")).rejects.toMatchObject({ code: "refused" });
    expect(existsSync(join(home, "apps", "notes", "matrix.json"))).toBe(true);
    await installer.close();
  });
});
