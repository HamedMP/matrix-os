import { execFile } from "node:child_process";
import { mkdir, mkdtemp, opendir, realpath, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { githubOwnerEnvironment } from "./github-owner-environment.js";

const exec = promisify(execFile);

async function firstCommit(repo: string, homePath: string) {
  const owner = { cwd: repo, timeout: 10_000, env: githubOwnerEnvironment(homePath) };
  const identity = async (key: string) => {
    const { stdout } = await exec("git", ["config", "--global", "--includes", "--default", "", "--get", key], owner);
    return stdout.trim();
  };
  const [name, email] = await Promise.all([identity("user.name"), identity("user.email")]);
  // Use the configured identity as a pair. Fresh homes keep the bootstrap identity for this commit only.
  const author = name && email ? { name, email } : { name: "Matrix", email: "matrix@localhost" };
  const options = { ...owner, env: { ...owner.env, GIT_CONFIG_GLOBAL: "/dev/null" } };
  await exec("git", ["init", "--template=", "-b", "main"], options);
  await exec("git", [
    "-c", `user.name=${author.name}`, "-c", `user.email=${author.email}`, "-c", "core.hooksPath=/dev/null",
    "commit", "--no-gpg-sign", "--allow-empty", "-m", "Initialize project",
  ], options);
}

/** Publish a new scratch project with a HEAD to branch from. Failure leaves its name free for retry. */
export async function initializeScratchRepository(projectPath: string, homePath: string) {
  const parent = dirname(projectPath);
  await mkdir(parent, { recursive: true });
  const stage = await mkdtemp(join(parent, ".new-project-"));
  try {
    const repo = join(stage, "repo");
    await mkdir(repo);
    await firstCommit(repo, homePath);
    await rename(stage, projectPath);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/** Custom-folder creation binds an empty directory from mkdir. Existing files are never staged or committed. */
export async function prepareFolderWorktreeBase(root: string, homePath: string): Promise<boolean> {
  const folder = await opendir(root);
  const first = await folder.read().finally(() => folder.close());
  if (first) {
    try {
      const { stdout } = await exec("git", ["rev-parse", "--show-toplevel", "--verify", "HEAD^{commit}"], {
        cwd: root, timeout: 10_000, env: githubOwnerEnvironment(homePath),
      });
      return stdout.trimEnd().split("\n")[0] === await realpath(root);
    } catch (error: unknown) {
      if (!(error instanceof Error) || (error as { code?: unknown }).code !== 128) throw error;
      return false;
    }
  }
  const stage = await mkdtemp(join(root, ".new-project-"));
  try {
    await firstCommit(stage, homePath);
    await rename(join(stage, ".git"), join(root, ".git"));
    return true;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
