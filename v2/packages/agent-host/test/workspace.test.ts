import { test, expect } from "vite-plus/test";
import { mkdtemp, writeFile, symlink, rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { workspace } from "../src/tools/workspace.ts";

test("remote preview stays in the requested chat folder", async () => {
  const root = await mkdtemp(join(import.meta.dirname, ".files-"));
  try {
    const cwd = join(root, "repo");
    await mkdir(cwd);
    await writeFile(join(root, "private"), "outside");
    await symlink("../private", join(cwd, "link"));
    await writeFile(join(cwd, "file"), "test");
    const read = (name: string) => workspace({ action: "preview", cwd, path: join(cwd, name) });
    expect(await read("file")).toMatchObject({ text: "test" });
    await expect(read("link")).rejects.toThrow();
    await expect(read("../private")).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
