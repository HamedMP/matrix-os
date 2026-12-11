import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerLocalFolderListingIpc } from "@desktop/main/local-folder-listing";

const CHANNEL = "studio:list-folders";
const INVENTORY = "studio:ssh-folder-inventory";
const folders: string[] = [];
const filesystem = vi.hoisted(() => ({ beforeOpen: vi.fn<(path: unknown) => Promise<void>>() }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, async open(...args: Parameters<typeof actual.open>) {
    await filesystem.beforeOpen(args[0]);
    return actual.open(...args);
  } };
});

afterEach(async () => {
  filesystem.beforeOpen.mockReset();
  vi.unstubAllGlobals();
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { force: true, recursive: true })));
});

async function setup() {
  const fixture = await mkdtemp(join(tmpdir(), "studio-list-folders-"));
  folders.push(fixture);
  const home = join(fixture, "home");
  await mkdir(home);
  const isMainWindowSender = vi.fn((sender: unknown) => sender === "main");
  const profileId = vi.fn(async () => "installed-profile");
  let bindingId = "a".repeat(43);
  const directoryRead = vi.fn(() => "remote-only");
  const listSavedSsh = vi.fn(async (request: { computerId: string; path: string }, _signal: AbortSignal, expectedId: string) => {
    if (expectedId !== bindingId) return { status: "error" as const, code: "target_changed" as const };
    return { status: "ok" as const, computerId: request.computerId, path: request.path,
      entries: [{ name: directoryRead(), isDir: true, isGitRepo: false }], truncated: false };
  });
  const ipc = { handle: vi.fn<(channel: string, handler: (event: unknown, payload: unknown) => Promise<unknown>) => void>() };
  registerLocalFolderListingIpc(ipc, { home, isMainWindowSender, profileId, ssh: {
    inventory: async () => [{ computerId: "ssh:ci", bindingId }], listFolders: listSavedSsh,
  } });
  expect(ipc.handle).toHaveBeenCalledWith(CHANNEL, expect.any(Function));
  const handler = ipc.handle.mock.calls.find(([channel]) => channel === CHANNEL)![1];
  const inventoryHandler = ipc.handle.mock.calls.find(([channel]) => channel === INVENTORY)![1];
  const observedBinding = async () => {
    const reply = await inventoryHandler("main", {}) as { bindings: [{ computerId: string; bindingId: string }] };
    expect(reply.bindings[0].computerId).toBe("ssh:ci");
    return reply.bindings[0].bindingId;
  };
  const replaceMachine = () => { bindingId = "b".repeat(43); };
  const list = (path: string, options?: { includeHidden?: boolean; cursor?: string }) => handler("main", { computerId: "local", path, ...options });
  return { home, fixture, handler, inventoryHandler, observedBinding, replaceMachine, list, isMainWindowSender, profileId, listSavedSsh, directoryRead };
}

describe("This computer folder browser listing", () => {
  it("lists one directory and reads a Git branch without exposing protected or linked names", async () => {
    const { home, fixture, list } = await setup();
    const repo = join(home, "my checkout");
    await mkdir(repo);
    execFileSync("git", ["init", "--quiet", "-b", "local-browser-test", repo]);
    await mkdir(join(repo, "nested"));
    await mkdir(join(home, ".ordinary"));
    await mkdir(join(home, ".ssh"));
    await mkdir(join(fixture, "outside"));
    await symlink(join(fixture, "outside"), join(home, "escaped"), "dir");
    await writeFile(join(home, "readme.txt"), "not returned");

    const repoEntry = { name: "my checkout", isDir: true, isGitRepo: true, branch: "local-browser-test" };
    const fileEntry = { name: "readme.txt", isDir: false, isGitRepo: false };
    await expect(list("")).resolves.toEqual({ status: "ok", computerId: "local", path: "", entries: [repoEntry, fileEntry], truncated: false });
    await expect(list("", { includeHidden: true })).resolves.toEqual({
      status: "ok", computerId: "local", path: "", truncated: false,
      entries: [{ name: ".ordinary", isDir: true, isGitRepo: false }, repoEntry, fileEntry],
    });
    await expect(list("my checkout")).resolves.toEqual({
      status: "ok", computerId: "local", path: "my checkout", truncated: false,
      entries: [{ name: "nested", isDir: true, isGitRepo: false }],
    });
    await expect(list(".ssh", { includeHidden: true })).resolves.toEqual({ status: "error", code: "forbidden" });
  });

  it("rejects out-of-home and link paths, distinguishes missing and file paths, and permits readonly directories", async () => {
    const { home, fixture, handler, list } = await setup();
    const outside = join(fixture, "outside");
    const readonly = join(home, "readonly");
    await mkdir(outside);
    await mkdir(readonly);
    await symlink(outside, join(home, "escape"), "dir");
    await symlink(readonly, join(home, "alias"), "dir");
    await writeFile(join(home, "notes.txt"), "content");
    await chmod(readonly, 0o500);
    await expect(list("readonly")).resolves.toMatchObject({ status: "ok", entries: [] });
    await expect(list("notes.txt")).resolves.toEqual({ status: "error", code: "not_directory" });
    await expect(list("missing")).resolves.toEqual({ status: "error", code: "not_found" });
    for (const path of ["escape", "alias", "../outside", outside]) {
      await expect(list(path)).resolves.toEqual({ status: "error", code: "invalid_path" });
    }
    await expect(handler("main", { computerId: "computer:primary", path: "" })).resolves.toEqual({ status: "error", code: "invalid_request" });
    await expect(handler("main", { computerId: "local", path: "", home: fixture })).resolves.toEqual({ status: "error", code: "invalid_request" });
    await expect(handler("terminal", { computerId: "local", path: "" })).rejects.toThrow("invalid request");
  });

  it("routes an SSH listing only to the saved binding and never reads a same-named local folder", async () => {
    const { home, handler, observedBinding, list, listSavedSsh } = await setup();
    await mkdir(join(home, "workspace", "local-only"), { recursive: true });
    const request = { computerId: "ssh:ci", path: "workspace" };
    const bindingId = await observedBinding();
    await expect(handler("main", { ...request, bindingId })).resolves.toMatchObject({ status: "ok", ...request, entries: [{ name: "remote-only" }] });
    expect(listSavedSsh).toHaveBeenCalledWith({ ...request, includeHidden: false }, expect.any(AbortSignal), bindingId);
    await expect(list("workspace")).resolves.toMatchObject({ status: "ok", computerId: "local", entries: [{ name: "local-only" }] });
    expect(listSavedSsh).toHaveBeenCalledTimes(1);
  });

  it("refuses an unbound fresh SSH directory read before calling the saved lister", async () => {
    const { handler, listSavedSsh } = await setup();
    await expect(handler("main", { computerId: "ssh:ci", path: "work" })).resolves.toEqual({ status: "error", code: "target_changed" });
    expect(listSavedSsh).not.toHaveBeenCalled();
  });

  it("refuses the first directory dispatch when a saved route changed after Main published the inventory proof", async () => {
    const { handler, inventoryHandler, observedBinding, replaceMachine, directoryRead } = await setup();
    await expect(inventoryHandler("terminal", {})).rejects.toThrow("invalid request");
    const first = await observedBinding();
    const request = { computerId: "ssh:ci", path: "work" };
    replaceMachine();
    await expect(handler("main", { ...request, bindingId: first })).resolves.toEqual({ status: "error", code: "target_changed" });
    expect(directoryRead).not.toHaveBeenCalled();
    const next = await observedBinding();
    expect(next).not.toBe(first);
    await expect(handler("main", { ...request, bindingId: next })).resolves.toMatchObject({ status: "ok" });
    expect(directoryRead).toHaveBeenCalledTimes(1);
  });

  it("marks an in-home worktree but never takes a branch from another root or protected Git metadata", async () => {
    const { home, fixture, list } = await setup();
    const directory = join(home, "workspace");
    await mkdir(directory);
    const metadata = join(home, "repo", ".git", "worktrees", "linked");
    const outside = join(fixture, "outside");
    const protectedGit = join(home, ".ssh", "git");
    for (const [name, gitDirectory] of [["worktree", metadata], ["other-root", outside], ["protected", protectedGit]] as const) {
      await mkdir(gitDirectory, { recursive: true });
      await writeFile(join(gitDirectory, "HEAD"), `ref: refs/heads/${name}\n`);
      await mkdir(join(directory, name));
      await writeFile(join(directory, name, ".git"), `gitdir: ${gitDirectory}\n`);
    }
    await expect(list("workspace")).resolves.toMatchObject({ status: "ok", entries: [
      { name: "other-root", isGitRepo: false }, { name: "protected", isGitRepo: false },
      { name: "worktree", isGitRepo: true, branch: "worktree" },
    ] });
  });

  it("discards a Git badge when its opened HEAD crosses a replaced metadata directory", async () => {
    const { home, fixture, list } = await setup();
    const repo = join(home, "workspace", "repo");
    const metadata = join(repo, ".git");
    const other = join(fixture, "other");
    await mkdir(metadata, { recursive: true });
    await mkdir(other);
    await writeFile(join(metadata, "HEAD"), "ref: refs/heads/original\n");
    await writeFile(join(other, "HEAD"), "ref: refs/heads/another-root\n");
    filesystem.beforeOpen.mockImplementation(async (path) => {
      if (path !== join(metadata, "HEAD")) return;
      await rename(metadata, join(repo, ".git-before"));
      await symlink(other, metadata, "dir");
    });

    await expect(list("workspace")).resolves.toMatchObject({ status: "ok", entries: [{ name: "repo", isGitRepo: false }] });
    expect(filesystem.beforeOpen).toHaveBeenCalledWith(join(metadata, "HEAD"));
  });

  it("keeps Windows OS-home browsing unavailable before reading the installation profile", async () => {
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    const { list, profileId } = await setup();
    await expect(list("")).resolves.toEqual({ status: "error", code: "unavailable" });
    expect(profileId).not.toHaveBeenCalled();
  });

  it("caps the page and rejects cursors from a different directory, hidden filter, profile or revision", async () => {
    const { home, list, profileId } = await setup();
    await mkdir(join(home, "many"));
    await mkdir(join(home, "elsewhere"));
    await Promise.all(Array.from({ length: 501 }, (_, i) => writeFile(join(home, "many", `file-${String(i).padStart(3, "0")}`), "")));
    const first = await list("many") as { entries: unknown[]; nextCursor: string };
    expect(first).toMatchObject({ status: "ok", truncated: true, nextCursor: expect.any(String) });
    expect(first.entries).toHaveLength(500);
    const cursor = { cursor: first.nextCursor };
    await expect(list("many", cursor)).resolves.toMatchObject({ status: "ok", truncated: false, entries: [{ name: "file-500" }] });
    await expect(list("elsewhere", cursor)).resolves.toEqual({ status: "error", code: "invalid_cursor" });
    await expect(list("many", { ...cursor, includeHidden: true })).resolves.toEqual({ status: "error", code: "invalid_cursor" });
    profileId.mockResolvedValueOnce("another-profile");
    await expect(list("many", cursor)).resolves.toEqual({ status: "error", code: "invalid_cursor" });
    await writeFile(join(home, "many", "new"), "");
    await expect(list("many", cursor)).resolves.toEqual({ status: "error", code: "invalid_cursor" });
  });

  it("discards a listing if its sender retires while the installation profile is read", async () => {
    const { list, isMainWindowSender, profileId } = await setup();
    const profile = Promise.withResolvers<string>();
    profileId.mockReturnValueOnce(profile.promise);
    const pending = list("");
    isMainWindowSender.mockReturnValue(false);
    profile.resolve("installed-profile");
    await expect(pending).resolves.toEqual({ status: "error", code: "target_changed" });
  });

  it("settles a request even when its installation profile read stalls", async () => {
    const { list, profileId, isMainWindowSender } = await setup();
    const profile = Promise.withResolvers<string>();
    profileId.mockReturnValueOnce(profile.promise);
    try {
      await expect(list("")).resolves.toEqual({ status: "error", code: "timeout" });
      expect(isMainWindowSender).toHaveBeenCalledTimes(1);
      await expect(list("")).resolves.toMatchObject({ status: "ok", entries: [] });
    } finally { profile.resolve("installed-profile"); }
  }, 8000);
});
