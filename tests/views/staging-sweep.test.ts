import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createViewInstaller } from "../../packages/gateway/src/views/install";

it("periodically removes crash-left clones while preserving an active preview and symlinks", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const home = await mkdtemp(join(tmpdir(), "view-staging-sweep-"));
  const staging = join(home, "staging");
  const stale = join(staging, "matrix-view-src-crashed");
  const active = join(staging, "matrix-view-src-active");
  const symlinkTarget = join(home, "elsewhere");
  const dir = join(active, "src");
  let now = Date.now();
  const backdate = (path: string, age: number) => utimes(path, new Date(now - age), new Date(now - age));

  await mkdir(stale, { recursive: true });
  await backdate(stale, 14 * 60_000 + 30_000);
  await mkdir(symlinkTarget);
  await writeFile(join(symlinkTarget, "keep"), "owner data");
  await backdate(symlinkTarget, 60 * 60_000);
  await symlink(symlinkTarget, join(staging, "matrix-view-src-linked"));
  const installer = createViewInstaller({
    homePath: home,
    stagingRoot: staging,
    now: () => now,
    fetch: async () => {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "matrix.json"), JSON.stringify({
        name: "Demo", slug: "demo", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0",
        contributes: { views: [{ id: "main", title: "Main", entry: "index.html" }] },
      }));
      await writeFile(join(dir, "index.html"), "<!doctype html>");
      await backdate(active, 60 * 60_000);
      return { dir, sha: "1".repeat(40), cleanup: () => rm(active, { recursive: true, force: true }) };
    },
  });
  try {
    await installer.ready();
    expect(await readdir(staging)).toContain("matrix-view-src-crashed");
    const preview = await installer.preview({ git: "https://github.com/acme/demo" });

    now += 60_000;
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(async () => {
      expect((await readdir(staging)).sort()).toEqual(["matrix-view-src-active", "matrix-view-src-linked"]);
    });
    expect(await readdir(symlinkTarget)).toEqual(["keep"]);
    await expect(installer.commit(preview.previewId, [])).resolves.toMatchObject({ app: "demo" });
  } finally {
    await installer.close();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    await rm(home, { recursive: true, force: true });
  }
});
