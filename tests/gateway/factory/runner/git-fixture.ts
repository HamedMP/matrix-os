import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export const GIT_ENV = {
  GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com",
  GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
};

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, env: { ...process.env, ...GIT_ENV, HOME: cwd } });
  return stdout.trim();
}

/** A bare remote with `main` holding one commit, plus a scratch home for the runner. */
export async function createBareRemote(): Promise<{ root: string; home: string; remote: string; remoteUrl: (repo: string) => string; destroy(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "factory-git-"));
  const remote = join(root, "remote.git");
  const seed = join(root, "seed");
  const home = join(root, "home");
  await mkdir(home, { recursive: true });
  await mkdir(seed, { recursive: true });
  await exec("git", ["init", "--bare", "-b", "main", remote]);
  await git(seed, "init", "-b", "main");
  await writeFile(join(seed, "README.md"), "# demo\n");
  await git(seed, "add", ".");
  await git(seed, "commit", "-m", "chore: seed");
  await git(seed, "remote", "add", "origin", remote);
  await git(seed, "push", "origin", "main");
  return { root, home, remote, remoteUrl: () => remote, destroy: () => rm(root, { recursive: true, force: true }) };
}

/** Commit a file in a worktree as the agent would. */
export async function agentCommit(path: string, file: string, content: string, message = "feat: change"): Promise<void> {
  await mkdir(join(path, file, ".."), { recursive: true });
  await writeFile(join(path, file), content);
  await git(path, "add", "-A");
  await git(path, "commit", "-m", message);
}
