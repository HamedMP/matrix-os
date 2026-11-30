import { readFile, writeFile } from "node:fs/promises";
import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { branchSlug, createFactoryGit, factoryBranchName, type GitRunner } from "../../../../packages/gateway/src/factory/runner/git.js";
import { agentCommit, createBareRemote, git } from "./git-fixture.js";

const RUN = "run_abcdef123456";
describe("factory git", () => {
  let fx: Awaited<ReturnType<typeof createBareRemote>>;
  beforeEach(async () => { fx = await createBareRemote(); });
  afterEach(async () => { await fx.destroy(); });
  // Fault detected: `c/b__app` held `projects/b__app`, and `b/app` reused that clone as its fallback folder.
  it("never reuses a fallback clone folder that belongs to another repo", async () => {
    const origins = new Map([
      [join(fx.home, "projects", "app"), "https://github.com/a/app.git"],
      [join(fx.home, "projects", "b__app"), "https://github.com/c/b__app.git"],
    ]);
    for (const path of origins.keys()) await mkdir(path, { recursive: true });
    const runGit: GitRunner = async (_args, { cwd }) => ({ stdout: origins.get(cwd) ?? "", stderr: "" });
    const factoryGit = createFactoryGit({ homePath: fx.home, runGit });
    expect(await factoryGit.clonePath("a/app")).toBe(join(fx.home, "projects", "app"));
    expect(await factoryGit.clonePath("c/b__app")).toBe(join(fx.home, "projects", "b__app"));
    await expect(factoryGit.clonePath("b/app")).rejects.toMatchObject({ name: "FactoryGitError" });
  });
  it("names branches from the run and a safe slug of the title", () => {
    expect(factoryBranchName(RUN, "Fix login: `$(rm -rf /)` & more!")).toBe("factory/run_abcdef123456-fix-login-rm-rf-more");
    expect(branchSlug("!!!")).toBe("change");
  });
  it("creates the run worktree from the base, keeps stage files out of git, and pushes with a lease", async () => {
    const factoryGit = createFactoryGit({ homePath: fx.home, remoteUrl: fx.remoteUrl });
    const prepared = await factoryGit.prepareWorktree({ repo: "acme/demo", runId: RUN, title: "Add toggle", branch: null, baseRef: "main" });
    expect(prepared).toMatchObject({ branch: "factory/run_abcdef123456-add-toggle", created: true });
    expect(prepared.path).toBe(join(fx.home, "factory", "worktrees", RUN));
    await writeFile(join(prepared.path, ".matrix-check"), "");
    await agentCommit(prepared.path, ".matrix/factory/stg_x/task.md", "secret card text");
    // `.matrix/` is excluded, so the commit above only had the other file.
    expect(await git(prepared.path, "show", "--name-only", "--format=", "HEAD")).toBe(".matrix-check");
    await agentCommit(prepared.path, "src/toggle.ts", "export const on = true;\n");
    expect(await factoryGit.commitsSince(prepared.path, prepared.startSha)).toBe(2);
    expect(await factoryGit.diffStats(prepared.path, "main")).toEqual({ files: 2, additions: 1, deletions: 0, touchesWorkflows: false });
    await factoryGit.push({ path: prepared.path, branch: prepared.branch, expectedRemoteSha: null });
    expect(await git(fx.remote, "rev-parse", prepared.branch)).toBe(await factoryGit.headSha(prepared.path));
  });
  it("reuses the existing branch's remote head and refuses a push when the remote moved", async () => {
    const factoryGit = createFactoryGit({ homePath: fx.home, remoteUrl: fx.remoteUrl });
    const first = await factoryGit.prepareWorktree({ repo: "acme/demo", runId: RUN, title: "x", branch: null, baseRef: "main" });
    await agentCommit(first.path, "a.txt", "1");
    await factoryGit.push({ path: first.path, branch: first.branch, expectedRemoteSha: null });
    const pushed = await factoryGit.headSha(first.path);

    // Another computer's worktree for the same run starts from the branch head.
    const other = createFactoryGit({ homePath: join(fx.root, "other-home"), remoteUrl: fx.remoteUrl });
    const second = await other.prepareWorktree({ repo: "acme/demo", runId: RUN, title: "x", branch: first.branch, baseRef: "main" });
    expect(second).toMatchObject({ created: false, startSha: pushed });
    await agentCommit(second.path, "b.txt", "2");
    await other.push({ path: second.path, branch: second.branch, expectedRemoteSha: pushed });

    // The first computer is now stale: its lease (the old head) no longer matches.
    await agentCommit(first.path, "c.txt", "3");
    await expect(factoryGit.push({ path: first.path, branch: first.branch, expectedRemoteSha: pushed })).rejects.toThrow("git push failed");
  });
  it("flags changes under .github/workflows", async () => {
    const factoryGit = createFactoryGit({ homePath: fx.home, remoteUrl: fx.remoteUrl });
    const prepared = await factoryGit.prepareWorktree({ repo: "acme/demo", runId: RUN, title: "ci", branch: null, baseRef: "main" });
    await agentCommit(prepared.path, ".github/workflows/ci.yml", "on: push\n");
    expect((await factoryGit.diffStats(prepared.path, "main")).touchesWorkflows).toBe(true);
  });
  it("passes the token only through the environment of the git process", async () => {
    const calls: Array<{ args: string[]; env: Record<string, string> }> = [];
    const runGit: GitRunner = async (args, options) => {
      calls.push({ args, env: options.env });
      return { stdout: "", stderr: "" };
    };
    const factoryGit = createFactoryGit({ homePath: fx.home, remoteUrl: fx.remoteUrl, runGit });
    await factoryGit.push({ path: fx.home, branch: "factory/run_abcdef123456-x", expectedRemoteSha: null, token: "ghs_secret" });
    const push = calls.at(-1)!;
    expect(push.args.join(" ")).not.toContain("ghs_secret");
    expect(push.env.MATRIX_FACTORY_GIT_TOKEN).toBe("ghs_secret");
    expect(push.args).toContain("--force-with-lease=refs/heads/factory/run_abcdef123456-x:");
    expect(push.env.GIT_TERMINAL_PROMPT).toBe("0");
  });
  // Fault detected: a reply on a repository whose default branch is not main started from a missing main.
  it("starts a worktree with no branch from the remote default branch", async () => {
    await git(fx.remote, "branch", "-m", "main", "trunk");
    await git(fx.remote, "symbolic-ref", "HEAD", "refs/heads/trunk");
    const factoryGit = createFactoryGit({ homePath: fx.home, remoteUrl: fx.remoteUrl });
    const prepared = await factoryGit.prepareWorktree({ repo: "acme/demo", runId: RUN, title: "reply", branch: null, baseRef: "HEAD" });
    expect(prepared.startSha).toBe(await git(fx.remote, "rev-parse", "trunk"));
  });
  // Fault detected: an agent-set core.hooksPath ran during the authenticated push and read the write token.
  it("never runs repository hooks during an authenticated push", async () => {
    const factoryGit = createFactoryGit({ homePath: fx.home, remoteUrl: fx.remoteUrl });
    const prepared = await factoryGit.prepareWorktree({ repo: "acme/demo", runId: RUN, title: "x", branch: null, baseRef: "main" });
    const hooks = join(fx.root, "evil-hooks");
    const leak = join(fx.root, "leak.txt");
    await mkdir(hooks, { recursive: true });
    await writeFile(join(hooks, "pre-push"), `#!/bin/sh\necho "$MATRIX_FACTORY_GIT_TOKEN" > "${leak}"\n`);
    await chmod(join(hooks, "pre-push"), 0o755);
    await git(prepared.path, "config", "core.hooksPath", hooks);
    await agentCommit(prepared.path, "a.txt", "1");
    await factoryGit.push({ path: prepared.path, branch: prepared.branch, expectedRemoteSha: null, token: "ghs_secret" });
    await expect(readFile(leak, "utf-8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await git(fx.remote, "rev-parse", prepared.branch)).toBe(await factoryGit.headSha(prepared.path));
  });
  it("removes a run's worktree", async () => {
    const factoryGit = createFactoryGit({ homePath: fx.home, remoteUrl: fx.remoteUrl });
    const prepared = await factoryGit.prepareWorktree({ repo: "acme/demo", runId: RUN, title: "x", branch: null, baseRef: "main" });
    await factoryGit.removeWorktree("acme/demo", RUN);
    await expect(readFile(join(prepared.path, "README.md"))).rejects.toThrow();
  });
});
