import { execFile } from "node:child_process";
import { mkdir, mkdtemp, opendir, realpath, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { githubOwnerEnvironment } from "./github-owner-environment.js";

const exec = promisify(execFile);

async function firstCommit(repo: string, homePath: string) {
  const options = { cwd: repo, timeout: 10_000, env: githubOwnerEnvironment(homePath) };
  await exec("git", ["init", "--template=", "-b", "main"], options);
  await exec("git", ["-c", "user.name=Matrix", "-c", "user.email=matrix@localhost",
    "-c", "core.hooksPath=/dev/null", "commit", "--no-gpg-sign", "--allow-empty", "-m", "Initialize project"], options);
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
