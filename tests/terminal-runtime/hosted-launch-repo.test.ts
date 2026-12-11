import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { createHostedLaunchRepoWriter, readHostedLaunchRepoFacts } from "../../packages/terminal-runtime/src/hosted-launch-repo-facts.js";
import { readHostedLaunchRepo } from "../../packages/terminal-runtime/src/hosted-launch-repo.js";

const exec = promisify(execFile);
const tempPaths: string[] = [];

async function tempHome() {
  const home = await mkdtemp(join(tmpdir(), "matrix-launch-repo-"));
  tempPaths.push(home);
  return home;
}

async function git(cwd: string, ...args: string[]) {
  return exec("/usr/bin/git", args, { cwd, timeout: 5_000, maxBuffer: 8_192 });
}

afterEach(async () => {
  await Promise.all(tempPaths.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

describe("hosted terminal launch repository identity", () => {
  it("uses the actual checkout origin from a nested directory and a linked worktree", async () => {
    const home = await tempHome();
    const repo = join(home, "checkout");
    const launch = join(repo, "nested");
    const worktree = join(home, "task-worktree");
    await mkdir(launch, { recursive: true });
    await git(repo, "init", "--quiet");
    await git(repo, "config", "--local", "remote.origin.url", "git@github.com:Owner/Project.git");
    await git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false",
      "commit", "--allow-empty", "--quiet", "-m", "fixture");
    await git(repo, "worktree", "add", "--detach", worktree);
    expect(await readHostedLaunchRepo(home, launch)).toBe("github.com/owner/project");
    expect(await readHostedLaunchRepo(home, worktree)).toBe("github.com/owner/project");
  });

  it("does not use an included config, a duplicate origin or a same-named unrelated checkout", async () => {
    const home = await tempHome();
    const repo = join(home, "first", "checkout");
    const other = join(home, "other", "checkout");
    await mkdir(repo, { recursive: true });
    await mkdir(other, { recursive: true });
    await git(repo, "init", "--quiet");
    await git(other, "init", "--quiet");
    const include = join(home, "included-config");
    await writeFile(include, '[remote "origin"]\nurl = https://github.com/owner/project.git\n');
    await git(repo, "config", "--local", "include.path", include);
    expect(await readHostedLaunchRepo(home, repo)).toBeUndefined();
    await git(repo, "config", "--local", "--add", "remote.origin.url", "https://github.com/owner/project.git");
    await git(repo, "config", "--local", "--add", "remote.origin.url", "https://github.com/owner/another.git");
    expect(await readHostedLaunchRepo(home, repo)).toBeUndefined();
    await git(other, "config", "--local", "remote.origin.url", "https://github.com/other/project.git");
    expect(await readHostedLaunchRepo(home, other)).toBe("github.com/other/project");
  });

  it("refuses a checkout, common Git directory or local config outside the admitted owner home", async () => {
    const home = await tempHome();
    const outside = await tempHome();
    await git(outside, "init", "--quiet");
    await git(outside, "config", "--local", "remote.origin.url", "https://github.com/other/project.git");
    const checkout = join(home, "checkout");
    const nested = join(home, "nested");
    await mkdir(checkout);
    await mkdir(nested);
    await writeFile(join(checkout, ".git"), `gitdir: ${join(outside, ".git")}\n`);
    await symlink(outside, join(home, "link"));
    await git(nested, "init", "--quiet");
    await rm(join(nested, ".git", "config"));
    await symlink(join(outside, ".git", "config"), join(nested, ".git", "config"));
    await expect(readHostedLaunchRepo(home, join(home, "link"))).resolves.toBeUndefined();
    await expect(readHostedLaunchRepo(home, checkout)).resolves.toBeUndefined();
    await expect(readHostedLaunchRepo(home, nested)).resolves.toBeUndefined();
  });
});

describe("hosted terminal launch facts", () => {
  it("preserves an exact birth across runtime restart and a later origin change", async () => {
    const home = await tempHome();
    const repo = join(home, "task-worktree");
    await mkdir(repo);
    await git(repo, "init", "--quiet");
    await git(repo, "config", "--local", "remote.origin.url", "git@github.com:Owner/Project.git");
    const scope = { homePath: home, ownerId: "fixture-owner", runtimeSlot: "primary", machineId: "fixture-main" };
    const ref = {
      id: `tt_${"1".repeat(32)}`, workspaceId: `tws_${"2".repeat(32)}`,
      incarnation: `ti_${"3".repeat(32)}`, accessScope: "owner",
    } as const;
    const origin = await readHostedLaunchRepo(home, repo);
    expect(origin).toBe("github.com/owner/project");
    await createHostedLaunchRepoWriter(scope, "runtime")(ref, origin!);

    await git(repo, "config", "--local", "remote.origin.url", "https://github.com/other/project.git");
    const newOrigin = await readHostedLaunchRepo(home, repo);
    expect(newOrigin).toBe("github.com/other/project");
    await createHostedLaunchRepoWriter(scope, "runtime")(ref, newOrigin!);
    const key = `${ref.workspaceId}:${ref.id}:${ref.incarnation}`;
    const recovered = await readHostedLaunchRepoFacts(scope);
    expect(recovered.get(key)).toBe("github.com/owner/project");
    expect(recovered.get(`${ref.workspaceId}:${ref.id}:ti_${"4".repeat(32)}`)).toBeUndefined();
    await expect(readHostedLaunchRepoFacts({ ...scope, runtimeSlot: "other", machineId: "fixture-other" })).resolves.toEqual(new Map());
    await expect(readHostedLaunchRepoFacts({ ...scope, ownerId: "other-owner" })).resolves.toEqual(new Map());
  });
});
