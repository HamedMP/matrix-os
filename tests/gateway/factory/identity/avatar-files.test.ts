/**
 * Avatar files on the owner's computer: temp files a crash left behind are
 * swept on a recurring timer, not only when another avatar is written.
 */
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFactoryAvatarFiles, FACTORY_AVATAR_DIR } from "../../../../packages/gateway/src/factory/identity/avatar-files.js";

let home: string;
let dir: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "factory-avatars-"));
  dir = join(home, FACTORY_AVATAR_DIR);
  await mkdir(dir, { recursive: true });
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function waitFor(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("condition not met");
}

describe("factory avatar files cleanup", () => {
  // Fault detected: a temp file from an interrupted upload stayed forever because no later upload happened.
  it("sweeps stale temp files on a recurring timer until stopped, never following symlinks", async () => {
    let clock = Date.now();
    const files = createFactoryAvatarFiles({ homePath: home, now: () => clock, log: () => undefined });
    await writeFile(join(dir, "emp_ada000001.png.aaaaaaaaaaaa.tmp"), "partial");
    await writeFile(join(dir, "emp_ada000001.png"), "kept");
    const outside = join(home, "outside.txt");
    await writeFile(outside, "outside");
    await symlink(outside, join(dir, "emp_ada000001.png.bbbbbbbbbbbb.tmp"));
    files.start({ intervalMs: 10 });
    try {
      // Fresh temp files survive: an upload may still be writing them.
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect((await readdir(dir)).sort()).toContain("emp_ada000001.png.aaaaaaaaaaaa.tmp");
      clock += 2 * 60 * 60 * 1000;
      await waitFor(async () => !(await readdir(dir)).includes("emp_ada000001.png.aaaaaaaaaaaa.tmp"));
      expect((await readdir(dir)).sort()).toEqual(["emp_ada000001.png", "emp_ada000001.png.bbbbbbbbbbbb.tmp"]);
      expect((await readdir(home)).includes("outside.txt")).toBe(true);
    } finally {
      files.stop();
    }
    await writeFile(join(dir, "emp_ada000002.png.cccccccccccc.tmp"), "partial");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(await readdir(dir)).toContain("emp_ada000002.png.cccccccccccc.tmp");
  });
});
