import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSavedSshFolderLister } from "@desktop/main/local-terminals/saved-ssh-folder-list";

let root: string;
let home: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mx-ssh-folders-"));
  home = join(root, "home");
  await mkdir(home);
});
afterEach(() => rm(root, { recursive: true, force: true }));

function runHelper(argv: readonly string[]) {
  return new Promise<unknown>((resolve, reject) => {
    execFile(argv[0]!, argv.slice(1), { env: { ...process.env, HOME: home }, encoding: "buffer", timeout: 5_000 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") return reject(error);
      resolve({ code: error?.code ?? 0, stdout: stdout.toString("base64"), stderr: stderr.toString("base64"), truncated: false, timed_out: false });
    });
  });
}

function fixture() {
  let bindingId = "binding-a";
  const run = vi.fn(runHelper);
  const listFolders = createSavedSshFolderLister(async (computerId, read) => {
    expect(computerId).toBe("ssh:ci");
    return read({ bindingId, run });
  });
  return { listFolders, run, replaceBinding: () => { bindingId = "binding-b"; } };
}

it("lists exact remote home children and bounded Git HEAD metadata, skipping protected folders and links", async () => {
  const { listFolders } = fixture();
  await mkdir(join(home, "my checkout", ".git", "objects"), { recursive: true });
  await writeFile(join(home, "my checkout", ".git", "HEAD"), "ref: refs/heads/feature/browse\n");
  await mkdir(join(home, ".hidden"));
  await mkdir(join(home, ".ssh"));
  await symlink(root, join(home, "escape"));
  await writeFile(join(home, "regular.txt"), "data");
  await expect(listFolders({ computerId: "ssh:ci", path: "", includeHidden: true })).resolves.toEqual({
    status: "ok", computerId: "ssh:ci", path: "", truncated: false,
    entries: [
      { name: ".hidden", isDir: true, isGitRepo: false },
      { name: "my checkout", isDir: true, isGitRepo: true, branch: "feature/browse" },
    ],
  });
  await expect(listFolders({ computerId: "ssh:ci", path: ".ssh", includeHidden: true })).resolves.toEqual({ status: "error", code: "forbidden" });
  await expect(listFolders({ computerId: "ssh:ci", path: "escape" })).resolves.toEqual({ status: "error", code: "forbidden" });
  await expect(listFolders({ computerId: "ssh:ci", path: "missing" })).resolves.toEqual({ status: "error", code: "not_found" });
  await expect(listFolders({ computerId: "ssh:ci", path: "regular.txt" })).resolves.toEqual({ status: "error", code: "not_directory" });
});

it("passes only fixed argv and never executes shell characters in the folder name", async () => {
  const { listFolders, run } = fixture();
  const name = "$(touch untouched); 'literal'";
  await mkdir(join(home, name));
  await mkdir(join(home, name, "child"));
  await expect(listFolders({ computerId: "ssh:ci", path: name })).resolves.toEqual({
    status: "ok", computerId: "ssh:ci", path: name, truncated: false,
    entries: [{ name: "child", isDir: true, isGitRepo: false }],
  });
  await expect(listFolders({ computerId: "ssh:ci", path: "../" })).resolves.toEqual({ status: "error", code: "invalid_path" });
  expect(run).toHaveBeenCalledTimes(1);
  const argv = run.mock.calls[0]![0];
  expect(argv).toContain(name);
  expect(argv.find((argument) => argument.includes("-print0"))).not.toContain(name);
});

it("resumes a bounded page on the exact binding and rejects stale or differently scoped cursors", async () => {
  const { listFolders, run, replaceBinding } = fixture();
  await Promise.all(Array.from({ length: 501 }, (_, i) => mkdir(join(home, `dir-${i}`))));
  const request = { computerId: "ssh:ci", path: "" };
  const first = await listFolders(request);
  if (first.status !== "ok" || !first.nextCursor) throw new Error("Missing continuation");
  expect(first.entries).toHaveLength(500);
  expect(first.truncated).toBe(true);
  const cursor = first.nextCursor;
  const second = await listFolders({ ...request, cursor });
  if (second.status !== "ok") throw new Error("Missing next page");
  expect(second.entries).toHaveLength(1);
  expect(second.truncated).toBe(false);
  expect(new Set([...first.entries, ...second.entries].map(({ name }) => name)).size).toBe(501);
  await expect(listFolders({ ...request, cursor, includeHidden: true })).resolves.toEqual({ status: "error", code: "invalid_cursor" });
  replaceBinding();
  await expect(listFolders({ ...request, cursor })).resolves.toEqual({ status: "error", code: "target_changed" });
  expect(run).toHaveBeenCalledTimes(2);
});

it("refuses a fresh listing on a retired selection before dispatching to the replacement", async () => {
  const { listFolders, run, replaceBinding } = fixture();
  await mkdir(join(home, "replacement"));
  const request = { computerId: "ssh:ci", path: "" };
  replaceBinding();

  await expect(listFolders(request, undefined, "binding-a")).resolves.toEqual({ status: "error", code: "target_changed" });
  expect(run).not.toHaveBeenCalled();
  await expect(listFolders(request, undefined, "binding-b")).resolves.toMatchObject({
    status: "ok", entries: [{ name: "replacement", isDir: true }],
  });
  expect(run).toHaveBeenCalledOnce();
});

it("rejects continuation on a replaced remote directory even when the binding and names match", async () => {
  const { listFolders } = fixture();
  const names = Array.from({ length: 501 }, (_, i) => `dir-${i}`);
  await Promise.all(names.map((name) => mkdir(join(home, name))));
  const request = { computerId: "ssh:ci", path: "" };
  const first = await listFolders(request);
  if (first.status !== "ok" || !first.nextCursor) throw new Error("Missing continuation");
  await rename(home, join(root, "retired"));
  await mkdir(home);
  await Promise.all(names.map((name) => mkdir(join(home, name))));
  await expect(listFolders({ ...request, cursor: first.nextCursor })).resolves.toEqual({ status: "error", code: "target_changed" });
});

it("rejects a same-second folder addition with the original continuation entry intact", async () => {
  const { listFolders } = fixture();
  await Promise.all(Array.from({ length: 501 }, (_, i) => mkdir(join(home, `dir-${i}`))));
  const request = { computerId: "ssh:ci", path: "" };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await mkdir(join(home, `control-${attempt}`));
    const before = await stat(home);
    const first = await listFolders(request);
    if (first.status !== "ok" || !first.nextCursor) throw new Error("Missing continuation");
    await mkdir(join(home, `added-${attempt}`));
    const after = await stat(home);
    if (Math.floor(before.ctimeMs / 1000) !== Math.floor(after.ctimeMs / 1000)) continue;
    await expect(listFolders({ ...request, cursor: first.nextCursor })).resolves.toEqual({ status: "error", code: "target_changed" });
    return;
  }
  throw new Error("Fixture did not observe a same-second directory change");
});

it.each(["offline", "ssh_auth_required", "timeout", "target_changed"] as const)("keeps the transport's typed %s failure", async (code) => {
  const listFolders = createSavedSshFolderLister(async () => { throw Object.assign(new Error("Private SSH error"), { code }); });
  await expect(listFolders({ computerId: "ssh:ci", path: "" })).resolves.toEqual({ status: "error", code });
});
