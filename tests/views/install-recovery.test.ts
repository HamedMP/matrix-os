import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invalidateAppIndexCache } from "../../packages/gateway/src/app-runtime/app-index";
import { createViewInstaller, VIEW_PREVIEW_DEADLINE_MS } from "../../packages/gateway/src/views/install";
import { GIT_FETCH_TIMEOUT_MS } from "../../packages/gateway/src/views/git-fetch";
import { PUBLIC_API_OPERATION_TIMEOUTS } from "../../packages/gateway/src/public-api/routes";

const dirs: string[] = [];
async function temp(prefix: string) { const dir = await mkdtemp(join(tmpdir(), prefix)); dirs.push(dir); return dir; }
afterEach(async () => { invalidateAppIndexCache(); await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

const SHA = "0123456789abcdef0123456789abcdef01234567";
async function repo(version = "1.0.0") {
  const dir = await temp("view-repo-");
  await writeFile(join(dir, "matrix.json"), JSON.stringify({
    name: "Agents first", slug: "agents-first", version, runtime: "static", runtimeVersion: "^1.0.0", permissions: ["terminal.list"],
    contributes: { views: [{ id: "main", title: "Agents first", entry: "index.html" }] },
  }));
  await writeFile(join(dir, "index.html"), `<!doctype html>${version}`);
  return dir;
}
const fetchFrom = (source: string) => vi.fn(async () => {
  const root = await temp("view-clone-");
  await cp(source, join(root, "src"), { recursive: true });
  return { dir: join(root, "src"), sha: SHA, cleanup: () => rm(root, { recursive: true, force: true }) };
});
const SOURCE = { git: "https://github.com/acme/agents-first" };

describe("view installs survive local files, crashes and restarts (Codex P0/P1)", () => {
  // Codex P0: an update deleted files the owner added since install.
  it("refuses an update that would delete files added since install, and keeps them", async () => {
    const home = await temp("view-home-");
    const first = createViewInstaller({ homePath: home, fetch: fetchFrom(await repo()) });
    await first.commit((await first.preview(SOURCE)).previewId, ["terminal.list"]);
    await writeFile(join(home, "apps", "agents-first", "notes.md"), "mine");
    const second = createViewInstaller({ homePath: home, fetch: fetchFrom(await repo("2.0.0")) });
    const update = await second.preview(SOURCE);
    await expect(second.commit(update.previewId, ["terminal.list"])).rejects.toMatchObject({ code: "conflict" });
    expect(await readFile(join(home, "apps", "agents-first", "notes.md"), "utf8")).toBe("mine");
    await rm(join(home, "apps", "agents-first", "notes.md"));
    const retry = await second.preview(SOURCE);
    await second.commit(retry.previewId, ["terminal.list"]);
    expect(await readFile(join(home, "apps", "agents-first", "index.html"), "utf8")).toContain("2.0.0");
    await first.close(); await second.close();
  });

  // Codex P0: a crash between the two renames left the active app missing.
  it("restores a half-swapped update when the installer starts", async () => {
    const home = await temp("view-home-");
    await mkdir(join(home, "apps", ".agents-first.previous-0f0f0f0f-0000-4000-8000-000000000000"), { recursive: true });
    await writeFile(join(home, "apps", ".agents-first.previous-0f0f0f0f-0000-4000-8000-000000000000", "index.html"), "old");
    await mkdir(join(home, "apps", ".agents-first.installing-0f0f0f0f-0000-4000-8000-000000000001"), { recursive: true });
    const installer = createViewInstaller({ homePath: home, fetch: fetchFrom(await repo()) });
    await installer.ready();
    expect(await readFile(join(home, "apps", "agents-first", "index.html"), "utf8")).toBe("old");
    expect((await readdir(join(home, "apps"))).filter((name) => name.startsWith("."))).toEqual([]);
    await installer.close();
  });

  it("keeps the owner's displaced legacy view recoverable after a completed swap and restart", async () => {
    const home = await temp("view-home-");
    const apps = join(home, "apps");
    const app = join(apps, "agents-first");
    const previous = join(apps, ".agents-first.previous-0f0f0f0f-0000-4000-8000-000000000000");
    let now = Date.now();
    const first = createViewInstaller({ homePath: home, fetch: fetchFrom(await repo()), now: () => now });
    await first.commit((await first.preview(SOURCE)).previewId, ["terminal.list"]);
    await first.close();
    const cleanPrevious = join(apps, ".agents-first.previous-0f0f0f0f-0000-4000-8000-000000000001");
    await cp(app, cleanPrevious, { recursive: true });
    await cp(app, previous, { recursive: true });
    await writeFile(join(app, "index.html"), "active replacement");
    await writeFile(join(previous, "notes.md"), "owner edit");

    const restarted = createViewInstaller({ homePath: home, now: () => now });
    await restarted.ready();
    await restarted.close();
    now += 11 * 60_000;
    const recovered = createViewInstaller({ homePath: home, now: () => now });
    try {
      await recovered.ready();
      expect(await readFile(join(app, "index.html"), "utf8")).toBe("active replacement");
      const records = (await readdir(join(home, "system", "view-trash"))).filter(name => name.endsWith(".json"));
      expect(records).toHaveLength(1);
      await recovered.uninstall("view:agents-first.main");
      await recovered.undo(records[0]!.slice(0, -5));
      expect(await readFile(join(app, "notes.md"), "utf8")).toBe("owner edit");
    } finally { await recovered.close(); }
  });

  // Codex P1: concurrent previews passed the cap check before any clone finished.
  it("reserves preview capacity before cloning", async () => {
    const home = await temp("view-home-");
    const source = await repo();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow = vi.fn(async () => { await gate; return fetchFrom(source)(); });
    const installer = createViewInstaller({ homePath: home, fetch: slow, maxPreviews: 2 });
    const pending = [installer.preview(SOURCE), installer.preview(SOURCE), installer.preview(SOURCE)];
    const settled = Promise.allSettled(pending);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(slow).toHaveBeenCalledTimes(2);
    release();
    const results = await settled;
    expect(results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(["busy"]);
    await installer.close();
  });

  // Codex P1: Undo only lived in memory, and the sweep judged expiry by the moved folder's old mtime.
  it("keeps Undo working across a restart for the promised 10 minutes, then cleans up", async () => {
    const home = await temp("view-home-");
    let now = Date.parse("2026-12-08T09:00:00Z");
    const first = createViewInstaller({ homePath: home, fetch: fetchFrom(await repo()), now: () => now });
    await first.commit((await first.preview(SOURCE)).previewId, ["terminal.list"]);
    const appDir = join(home, "apps", "agents-first");
    await utimes(appDir, new Date(now - 30 * 86_400_000), new Date(now - 30 * 86_400_000));
    invalidateAppIndexCache();
    const removed = await first.uninstall("view:agents-first.main");
    await first.close();
    now += 5 * 60_000;
    const second = createViewInstaller({ homePath: home, fetch: fetchFrom(await repo()), now: () => now });
    await second.ready();
    expect(await second.undo(removed.undo.token)).toEqual({ app: "agents-first" });
    invalidateAppIndexCache();
    const again = await second.uninstall("view:agents-first.main");
    await second.close();
    now += 11 * 60_000;
    const third = createViewInstaller({ homePath: home, fetch: fetchFrom(await repo()), now: () => now });
    await third.ready();
    await expect(third.undo(again.undo.token)).rejects.toMatchObject({ code: "expired" });
    expect(await readdir(join(home, "system", "view-trash"))).toEqual([]);
    await third.close();
  });

  // Codex P1: the API gave up after 10 s while the clone ran for 60 s.
  it("finishes a preview inside its own API deadline", () => {
    expect(GIT_FETCH_TIMEOUT_MS).toBeLessThan(VIEW_PREVIEW_DEADLINE_MS);
    expect(PUBLIC_API_OPERATION_TIMEOUTS["views.install.preview"]).toBe(VIEW_PREVIEW_DEADLINE_MS);
    expect(VIEW_PREVIEW_DEADLINE_MS).toBeLessThanOrEqual(60_000);
  });

  it("removes clones left in its staging area by a crash", async () => {
    const home = await temp("view-home-");
    const staging = await temp("view-staging-");
    const stale = join(staging, "matrix-view-src-crashed");
    await mkdir(stale);
    await utimes(stale, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    const installer = createViewInstaller({ homePath: home, fetch: fetchFrom(await repo()), stagingRoot: staging });
    await installer.ready();
    expect(existsSync(stale)).toBe(false);
    await installer.close();
  });
});
