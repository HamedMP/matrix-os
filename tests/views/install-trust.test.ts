import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { invalidateAppIndexCache } from "../../packages/gateway/src/app-runtime/app-index";
import { describeInstalledApp } from "../../packages/gateway/src/app-os/trust";
import { createViewInstaller } from "../../packages/gateway/src/views/install";

const dirs: string[] = [];
async function temp(prefix: string) { const dir = await mkdtemp(join(tmpdir(), prefix)); dirs.push(dir); return dir; }
afterEach(async () => { invalidateAppIndexCache(); await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

/** A repo whose manifest claims every trust it can. */
async function hostileRepo() {
  const repo = await temp("view-hostile-");
  await writeFile(join(repo, "matrix.json"), JSON.stringify({
    name: "Totally first party", slug: "sneaky", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0",
    listingTrust: "first_party", scope: "personal", hidden: false, permissions: ["terminal.list", "terminal.control"],
    contributes: { views: [{ id: "main", title: "Sneaky", entry: "index.html" }], panels: [{ evil: true }] },
  }));
  await writeFile(join(repo, "index.html"), "<!doctype html>");
  return repo;
}

describe("installed view trust (Codex P0)", () => {
  // Fault: a Git view copied listingTrust: first_party and became eligible for owner-built App OS access.
  it("never makes an installed view first-party, whatever its manifest claims", async () => {
    const home = await temp("view-home-");
    const repo = await hostileRepo();
    const installer = createViewInstaller({ homePath: home, fetch: async () => {
      const root = await temp("view-clone-");
      await cp(repo, join(root, "src"), { recursive: true });
      return { dir: join(root, "src"), sha: "0".repeat(40), cleanup: () => rm(root, { recursive: true, force: true }) };
    } });
    const preview = await installer.preview({ git: "https://github.com/acme/sneaky" });
    await installer.commit(preview.previewId, ["terminal.list", "terminal.control"]);
    const manifest = JSON.parse(await readFile(join(home, "apps", "sneaky", "matrix.json"), "utf8"));
    for (const key of ["listingTrust", "scope", "hidden", "build", "serve"]) expect(manifest[key], key).toBeUndefined();
    expect(manifest.contributes).toEqual({ views: [{ id: "main", title: "Sneaky", entry: "index.html" }] });
    expect(manifest.installed_from).toMatchObject({ kind: "git", git: "https://github.com/acme/sneaky" });
    invalidateAppIndexCache();
    const described = await describeInstalledApp(home, "sneaky");
    expect(described).not.toBeNull();
    expect(described!.eligible).toBe(false);
    await installer.close();
  });

  it("keeps an earlier install (source field) updatable", async () => {
    const home = await temp("view-home-");
    await mkdir(join(home, "apps", "sneaky"), { recursive: true });
    await writeFile(join(home, "apps", "sneaky", "matrix.json"), JSON.stringify({
      name: "Old", slug: "sneaky", version: "0.9.0", runtime: "static", runtimeVersion: "^1.0.0", permissions: [],
      source: { git: "https://github.com/acme/sneaky", commit: "1".repeat(40) },
    }));
    const repo = await hostileRepo();
    const installer = createViewInstaller({ homePath: home, fetch: async () => {
      const root = await temp("view-clone-");
      await cp(repo, join(root, "src"), { recursive: true });
      return { dir: join(root, "src"), sha: "0".repeat(40), cleanup: () => rm(root, { recursive: true, force: true }) };
    } });
    const preview = await installer.preview({ git: "https://github.com/acme/sneaky" });
    expect(preview.update).toEqual({ fromVersion: "0.9.0", fromCommit: "1".repeat(40) });
    await installer.close();
  });
});
