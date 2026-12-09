import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The race the copy must survive, made deterministic: the moment a source file's read handle is
 * closed, the file at that path is replaced (a rename, so the path names a new file). A copy that
 * goes back to the path after hashing would pick up the replacement.
 */
const replaceOnClose = new Map<string, () => Promise<void>>();
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const replace = replaceOnClose.get(String(args[0]));
      if (!replace) return handle;
      const close = handle.close.bind(handle);
      let replaced: Promise<void> | null = null;
      // close() may be called more than once (the read stream and the caller); replace once.
      handle.close = async () => { await close(); replaced ??= replace(); await replaced; };
      return handle;
    },
  };
});

const { makeCleanCopy } = await import("../../../packages/gateway/src/store/clean-copy.js");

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
afterEach(async () => { replaceOnClose.clear(); await rm(root, { recursive: true, force: true }); });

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
    replaceOnClose.set(source, async () => {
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
