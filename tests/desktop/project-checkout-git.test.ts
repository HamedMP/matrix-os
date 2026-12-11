import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { readNativeCheckoutGit } from "../../desktop/src/main/project-checkouts/read-git";

const exec = promisify(execFile);
const roots: string[] = [];

async function git(cwd: string, ...args: string[]) {
  await exec("git", ["-c", "user.name=Checkout fixture", "-c", "user.email=checkout@example.test", ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
}

async function root() {
  const dir = await mkdtemp(join(tmpdir(), "studio-checkout-git-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("native checkout Git facts", () => {
  it("reads each exact worktree's branch, divergence and dirty status with the other checkout still present", async () => {
    const dir = await root();
    const main = join(dir, "main", "matrix-os");
    const other = join(dir, "second", "matrix-os");
    await mkdir(main, { recursive: true });
    await mkdir(join(dir, "second"));
    await git(main, "init", "-b", "main");
    await git(main, "commit", "--allow-empty", "-m", "base");
    await git(main, "branch", "base");
    await git(main, "branch", "--set-upstream-to=base", "main");
    await git(main, "worktree", "add", "-b", "topic", other);
    await git(other, "branch", "--set-upstream-to=base", "topic");
    await git(other, "commit", "--allow-empty", "-m", "worker");
    await writeFile(join(other, "untracked.txt"), "fixture");

    expect(await readNativeCheckoutGit(main)).toEqual({ branch: "main", ahead: 0, behind: 0, status: "clean" });
    expect(await readNativeCheckoutGit(other)).toEqual({ branch: "topic", ahead: 1, behind: 0, status: "dirty" });
  });

  it("distinguishes no upstream, detached HEAD and a plain folder from an unreadable target", async () => {
    const dir = await root();
    const repo = join(dir, "repo");
    await mkdir(repo);
    await git(repo, "init", "-b", "main");
    await git(repo, "commit", "--allow-empty", "-m", "base");
    expect(await readNativeCheckoutGit(repo)).toEqual({ branch: "main", ahead: null, behind: null, status: "clean" });
    await git(repo, "checkout", "--detach", "HEAD");
    expect(await readNativeCheckoutGit(repo)).toEqual({ branch: null, ahead: null, behind: null, status: "clean" });
    expect(await readNativeCheckoutGit(dir)).toEqual({ branch: null, ahead: null, behind: null, status: "not_git" });
    expect(await readNativeCheckoutGit(join(dir, "missing"))).toEqual({ branch: null, ahead: null, behind: null, status: "unavailable" });
  });
});
