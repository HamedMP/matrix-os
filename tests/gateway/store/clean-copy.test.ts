import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The race the copy must survive, made deterministic: the moment a source file's read handle is
 * closed, the file at that path is replaced (a rename, so the path names a new file). A copy that
 * goes back to the path after hashing would pick up the replacement.
 */
const replaceOnClose = new Map<string, () => Promise<void>>();
/** The other race: the moment an entry with this name has been lstat-ed, it is swapped. */
const swapAfterLstat = new Map<string, () => Promise<void>>();
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const info = await actual.lstat(...args);
      const name = String(args[0]).split("/").pop()!;
      const swap = swapAfterLstat.get(name);
      if (swap) { swapAfterLstat.delete(name); await swap(); }
      return info;
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      // Keyed by file name: the copy opens a file inside its pinned folder, not by its full path.
      const replace = replaceOnClose.get(String(args[0]).split("/").pop()!);
      if (!replace) return handle;
      const close = handle.close.bind(handle);
      let replaced: Promise<void> | null = null;
      // close() may be called more than once (the read stream and the caller); replace once.
      handle.close = async () => { await close(); replaced ??= replace(); await replaced; };
      return handle;
    },
  };
});

const { makeCleanCopy, CLEAN_COPY_LIMITS } = await import("../../../packages/gateway/src/store/clean-copy.js");
const { createStoreStagingSweeper, enterStage } = await import("../../../packages/gateway/src/store/staging.js");

const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
let root: string, appDir: string, target: string;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-clean-copy-"));
  appDir = join(root, "apps/garden");
  target = join(root, "staging/clean");
  await mkdir(join(appDir, "src"), { recursive: true });
  await writeFile(join(appDir, "index.html"), "<html>Garden</html>");
  await writeFile(join(appDir, "src/app.ts"), "export const checked = true;");
});
afterEach(async () => { replaceOnClose.clear(); swapAfterLstat.clear(); await rm(root, { recursive: true, force: true }); });

async function bytesUnder(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) total += (await stat(join(entry.parentPath, entry.name))).size;
  }
  return total;
}

describe.skipIf(process.platform !== "linux")("clean copy (R-SC-1, Codex P0)", () => {
  it("refuses an app folder that is itself a symlink, and copies nothing through it", async () => {
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "private.txt"), "not part of any app");
    const linked = join(root, "apps/linked");
    await symlink(outside, linked);
    await expect(makeCleanCopy(linked, target)).rejects.toMatchObject({ code: "invalid_request" });
    await expect(readdir(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("copies the bytes it hashed, even when the file is replaced right after it was read", async () => {
    const source = join(appDir, "src/app.ts");
    replaceOnClose.set("app.ts", async () => {
      await writeFile(`${source}.new`, "export const key = 'swapped in after the check';");
      await rename(`${source}.new`, source);
    });
    const files = await makeCleanCopy(appDir, target);
    // The replacement really happened, after the read.
    expect(await readFile(source, "utf8")).toContain("swapped in after the check");
    expect(files.map(f => f.path)).toEqual(["index.html", "src/app.ts"]);
    for (const file of files) {
      const copied = await readFile(join(target, file.path));
      expect(sha(copied), `${file.path} was copied from the bytes that were hashed`).toBe(file.sha256);
      expect(copied.length).toBe(file.bytes);
    }
    expect(await readFile(join(target, "src/app.ts"), "utf8")).toBe("export const checked = true;");
  });

  it("a subfolder swapped for a symlink after it was checked is refused, never read through (Codex P1)", async () => {
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "private.txt"), "not part of any app");
    swapAfterLstat.set("src", async () => {
      await rename(join(appDir, "src"), join(appDir, "src.real"));
      await symlink(outside, join(appDir, "src"));
    });
    await expect(makeCleanCopy(appDir, target)).rejects.toMatchObject({ code: "invalid_request" });
    // The swap really happened, and nothing behind the link was copied.
    expect(await readFile(join(appDir, "src/private.txt"), "utf8")).toBe("not part of any app");
    const staged = await readdir(target, { recursive: true });
    expect(staged.filter(name => name.endsWith("private.txt"))).toEqual([]);
  });

  it("stops at an aggregate byte budget, however many files stay under the per-file limit (Codex P1)", async () => {
    // Files just under the per-file limit: each is allowed, together they pass the clean copy's total budget.
    const size = CLEAN_COPY_LIMITS.maxFileBytes - 1024;
    const big = Buffer.alloc(size, 1);
    const count = Math.floor(CLEAN_COPY_LIMITS.maxTotalBytes / size) + 1;
    const names = Array.from({ length: count }, (_, i) => `f${String(i).padStart(2, "0")}.bin`);
    for (const name of names) await writeFile(join(appDir, name), big);
    await expect(makeCleanCopy(appDir, target)).rejects.toMatchObject({ code: "too_large" });
    expect(await bytesUnder(target)).toBeLessThanOrEqual(CLEAN_COPY_LIMITS.maxTotalBytes);
    // Under the budget it still copies.
    await rm(join(appDir, names.at(-1)!));
    await rm(join(appDir, names.at(-2)!));
    expect((await makeCleanCopy(appDir, target)).map(f => f.path)).toEqual([...names.slice(0, -2), "index.html", "src/app.ts"]);
  });

  it("copies a plain app as before: hashes, sizes and the text flag come from the file's bytes", async () => {
    const photo = Buffer.concat([Buffer.from("\x89PNG\0\0"), Buffer.alloc(70_000, 7)]);
    await writeFile(join(appDir, "photo.png"), photo);
    const files = await makeCleanCopy(appDir, target);
    expect(files).toEqual([
      { path: "index.html", sha256: sha("<html>Garden</html>"), bytes: 19, text: true },
      { path: "photo.png", sha256: sha(photo), bytes: photo.length, text: false },
      { path: "src/app.ts", sha256: sha("export const checked = true;"), bytes: 28, text: true },
    ]);
    expect(await readFile(join(target, "photo.png"))).toEqual(photo);
  });
});

describe.skipIf(process.platform !== "linux")("abandoned install staging is swept (Codex P1)", () => {
  const HOUR = 60 * 60_000;
  let homePath: string, installs: string;
  const aged = async (path: string, ageMs: number) => { const at = new Date(Date.now() - ageMs); await utimes(path, at, at); };
  async function stage(name: string, ageMs: number): Promise<string> {
    const dir = join(installs, name);
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(join(dir, "dist/index.html"), "<html>half staged</html>");
    await aged(dir, ageMs);
    return dir;
  }
  beforeEach(async () => {
    homePath = join(root, "home");
    installs = join(homePath, "data/store-staging/installs");
    await mkdir(installs, { recursive: true });
  });

  it("removes install staging older than an hour that no running install owns, and nothing else", async () => {
    await stage("11111111-2222-4333-8444-555555555555", 2 * HOUR);
    await stage("update-garden-1700000000000", 2 * HOUR);
    await stage("21111111-2222-4333-8444-555555555555", 10 * 60_000);
    const running = await stage("31111111-2222-4333-8444-555555555555", 2 * HOUR);
    const leave = enterStage(running);
    // An old entry that is a symlink is neither followed nor removed.
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "keep.txt"), "owner data");
    await symlink(outside, join(installs, "41111111-2222-4333-8444-555555555555"));
    // A stage holding a link to owner data: the link goes, what it points at stays.
    const withLink = await stage("51111111-2222-4333-8444-555555555555", 2 * HOUR);
    await symlink(outside, join(withLink, "escape"));
    await aged(withLink, 2 * HOUR);
    // Drafts are owned by the drafts module and are never swept by age.
    const draft = join(homePath, "data/store-staging/drafts/22222222-2222-4333-8444-555555555555");
    await mkdir(draft, { recursive: true });
    await writeFile(join(draft, "draft.json"), "{}");
    await aged(draft, 30 * 24 * HOUR);

    const sweeper = createStoreStagingSweeper({ homePath });
    try {
      expect(await sweeper.sweepOnce()).toBe(3);
      expect((await readdir(installs)).sort()).toEqual(["21111111-2222-4333-8444-555555555555", "31111111-2222-4333-8444-555555555555", "41111111-2222-4333-8444-555555555555"]);
      expect(await readFile(join(outside, "keep.txt"), "utf8")).toBe("owner data");
      expect(await readdir(draft)).toEqual(["draft.json"]);
      // Once the install is no longer running, its staging is abandoned too.
      leave();
      expect(await sweeper.sweepOnce()).toBe(1);
    } finally { sweeper.close(); }
  });

  it("leaves old unrelated directories in the installs folder", async () => {
    const unrelated = await stage("customer-backups", 2 * HOUR);
    const sweeper = createStoreStagingSweeper({ homePath });
    expect(await sweeper.sweepOnce()).toBe(0);
    expect((await stat(unrelated)).isDirectory()).toBe(true);
    sweeper.close();
  });

  it.each(["data", "data/store-staging"])("never sweeps through a linked %s ancestor", async ancestor => {
    const elsewhere = join(root, "elsewhere");
    const redirected = join(elsewhere, ancestor === "data" ? "store-staging/installs" : "installs");
    const job = "41111111-2222-4333-8444-555555555555";
    await mkdir(join(redirected, job), { recursive: true });
    await aged(join(redirected, job), 2 * HOUR);
    await rm(join(homePath, ancestor), { recursive: true, force: true });
    await symlink(elsewhere, join(homePath, ancestor));
    const sweeper = createStoreStagingSweeper({ homePath });
    expect(await sweeper.sweepOnce()).toBe(0);
    expect(await readdir(redirected)).toEqual([job]);
    sweeper.close();
  });

  it("sweeps on a timer until closed, and never through a staging folder that is a symlink", async () => {
    const sweeper = createStoreStagingSweeper({ homePath, intervalMs: 5 });
    sweeper.start();
    const first = await stage("61111111-2222-4333-8444-555555555555", 2 * HOUR);
    for (let i = 0; i < 200 && (await readdir(installs)).length > 0; i += 1) await new Promise(r => setTimeout(r, 10));
    await expect(stat(first)).rejects.toMatchObject({ code: "ENOENT" });
    sweeper.close();
    const later = await stage("71111111-2222-4333-8444-555555555555", 2 * HOUR);
    await new Promise(r => setTimeout(r, 40));
    expect((await stat(later)).isDirectory()).toBe(true);

    // The staging folder itself replaced by a link to somewhere else: nothing there is touched.
    const elsewhere = join(root, "elsewhere");
    await mkdir(join(elsewhere, "81111111-2222-4333-8444-555555555555"), { recursive: true });
    await aged(join(elsewhere, "81111111-2222-4333-8444-555555555555"), 2 * HOUR);
    await rm(installs, { recursive: true, force: true });
    await symlink(elsewhere, installs);
    const again = createStoreStagingSweeper({ homePath });
    expect(await again.sweepOnce()).toBe(0);
    expect(await readdir(elsewhere)).toEqual(["81111111-2222-4333-8444-555555555555"]);
    again.close();
  });
});
