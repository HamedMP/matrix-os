import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { listFolder, statEntry } from "./entries.ts";
import { isLaunchable } from "./launch.ts";
import { createHome, lexicalPath, resolveInsideHome, toHomePath, type Home } from "./paths.ts";

let root: string;
let home: Home;
let outside: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mos-files-"));
  const homeDir = path.join(root, "home");
  outside = path.join(root, "outside");
  await mkdir(path.join(homeDir, "docs"), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(outside, "secret.txt"), "secret");
  await writeFile(path.join(homeDir, "docs", "README.md"), "# Hi");
  await writeFile(path.join(homeDir, ".hidden"), "x");
  await symlink(outside, path.join(homeDir, "escape"));
  await symlink(path.join(outside, "secret.txt"), path.join(homeDir, "secret-link.txt"));
  await symlink(path.join(homeDir, "docs"), path.join(homeDir, "docs-link"));
  home = await createHome(homeDir);
});

afterAll(() => rm(root, { recursive: true, force: true }));

it("expands ~ and keeps paths inside home", () => {
  expect(lexicalPath(home, "~")).toBe(home.lexical);
  expect(lexicalPath(home, "~/docs/README.md")).toBe(path.join(home.lexical, "docs", "README.md"));
  expect(lexicalPath(home, path.join(home.lexical, "docs"))).toBe(path.join(home.lexical, "docs"));
  expect(toHomePath(home, path.join(home.lexical, "docs", "README.md"))).toBe("~/docs/README.md");
});

it("rejects lexical escapes and relative paths", () => {
  expect(() => lexicalPath(home, "~/../outside/secret.txt")).toThrow("not-allowed");
  expect(() => lexicalPath(home, "~/docs/../../outside")).toThrow("not-allowed");
  expect(() => lexicalPath(home, outside)).toThrow("not-allowed");
  expect(() => lexicalPath(home, "/")).toThrow("not-allowed");
  expect(() => lexicalPath(home, "docs")).toThrow("invalid");
  expect(() => lexicalPath(home, `${home.lexical}-sibling/x`)).toThrow("not-allowed");
});

it("rejects symlinks that point outside home", async () => {
  await expect(resolveInsideHome(home, "~/escape")).rejects.toThrow("not-allowed");
  await expect(resolveInsideHome(home, "~/escape/secret.txt")).rejects.toThrow("not-allowed");
  await expect(resolveInsideHome(home, "~/secret-link.txt")).rejects.toThrow("not-allowed");
  await expect(listFolder(home, { path: "~/escape" })).rejects.toThrow("not-allowed");
});

it("follows symlinks that stay inside home", async () => {
  const resolved = await resolveInsideHome(home, "~/docs-link");
  expect(resolved.real).toBe(path.join(home.real, "docs"));
  expect((await statEntry(home, "~/docs-link")).kind).toBe("folder");
});

it("lists folders first, hides dotfiles, and marks escaping links as symlinks", async () => {
  const listing = await listFolder(home, { path: "~" });
  expect(listing.entries.map((entry) => [entry.name, entry.kind])).toEqual([
    ["docs", "folder"],
    ["docs-link", "folder"],
    ["escape", "symlink"],
    ["secret-link.txt", "symlink"],
  ]);
  expect(listing.folder.path).toBe("~");
  const withHidden = await listFolder(home, { path: "~", hidden: true });
  expect(withHidden.entries.some((entry) => entry.name === ".hidden")).toBe(true);
});

it("pages a listing with a cursor", async () => {
  const first = await listFolder(home, { path: "~", limit: 3 });
  expect(first.entries).toHaveLength(3);
  expect(first.nextCursor).toBe("3");
  const second = await listFolder(home, { path: "~", limit: 3, cursor: "3" });
  expect(second.entries.map((entry) => entry.name)).toEqual(["secret-link.txt"]);
  expect(second.nextCursor).toBeNull();
});

it("reports missing paths and files that are not folders", async () => {
  await expect(listFolder(home, { path: "~/nope" })).rejects.toThrow("not-found");
  await expect(listFolder(home, { path: "~/docs/README.md" })).rejects.toThrow("not-a-folder");
});

it("refuses to launch executables and app bundles", () => {
  expect(isLaunchable("run.sh", 0o644, true, "linux")).toBe(true);
  expect(isLaunchable("tool", 0o755, true, "linux")).toBe(true);
  expect(isLaunchable("Matrix.app", 0o755, false, "darwin")).toBe(true);
  expect(isLaunchable("setup.exe", 0o644, true, "win32")).toBe(true);
  expect(isLaunchable("script.js", 0o644, true, "win32")).toBe(true);
  expect(isLaunchable("script.js", 0o644, true, "darwin")).toBe(false);
  expect(isLaunchable("notes.md", 0o644, true, "linux")).toBe(false);
  expect(isLaunchable("docs", 0o755, false, "linux")).toBe(false);
});
