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

test("the chat host lists only visible files and folders inside the selected remote checkout", async () => {
  const root = await mkdtemp(join(import.meta.dirname, ".files-"));
  try {
    const cwd = join(root, "repo");
    const path = join(cwd, "nested");
    await mkdir(path, { recursive: true });
    await writeFile(join(cwd, ".hidden"), "hidden");
    await writeFile(join(cwd, "readme"), "visible");
    await symlink(root, join(cwd, "parent"));
    const list = (folder: string) => workspace({ action: "list", cwd, path: folder });
    expect(await list(cwd)).toEqual({
      action: "list",
      entries: [
        { name: "nested", path, kind: "folder" },
        { name: "readme", path: join(cwd, "readme"), kind: "file" },
      ],
      nextCursor: null,
    });
    expect(await list(path)).toMatchObject({ entries: [] });
    await expect(list(join(cwd, "parent"))).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
