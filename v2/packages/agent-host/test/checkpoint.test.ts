import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test, expect } from "vite-plus/test";
import { snapshot, checkpoint, restore, Checkouts } from "../src/tools/checkpoint.ts";
import { checkout } from "./checkout-fixture.ts";

test("restore preserves staged and unstaged work and refuses later edits or a changed branch", async () => {
  const { cwd, write, run, cleanup } = await checkout();
  try {
    await write("tracked", "staged\n");
    await run("add", "tracked");
    await write("tracked", "my edit\n");
    await write("notes", "before\n");
    const before = await snapshot(cwd, cwd);
    await write("tracked", "replacement\n");
    await write("notes", "after\n");
    await write("created", "new\n");
    const point = await checkpoint(cwd, cwd, before);
    if (!point) throw new Error("Missing checkpoint");
    expect(point.paths).toEqual(["created", "notes", "tracked"]);
    await write("unrelated", "mine");
    await expect(restore(cwd, cwd, point)).rejects.toThrow("changed");
    await run("clean", "-f", "--", "unrelated");
    await run("switch", "-c", "another");
    await expect(restore(cwd, cwd, point)).rejects.toThrow("changed");
    await run("switch", "main");
    await restore(cwd, cwd, point);
    expect(await run("show", ":tracked")).toBe("staged");
    expect(await readFile(join(cwd, "tracked"), "utf8")).toBe("my edit\n");
    expect(await readFile(join(cwd, "notes"), "utf8")).toBe("before\n");
    await expect(readFile(join(cwd, "created"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(restore(cwd, cwd, point)).rejects.toThrow();
  } finally {
    await cleanup();
  }
});
test("overlapping work suppresses both snapshots and blocks checkout writes", async () => {
  const { cwd, cleanup } = await checkout();
  try {
    const jobs = new Checkouts();
    const a = await jobs.enter(cwd),
      b = await jobs.enter(cwd);
    expect(a?.lease.overlap).toBe(true);
    expect(b?.lease.overlap).toBe(true);
    await expect(jobs.exclusive(cwd, async () => true)).rejects.toThrow("Wait");
    a?.release();
    b?.release();
    expect(await jobs.exclusive(cwd, async () => true)).toBe(true);
  } finally {
    await cleanup();
  }
});
