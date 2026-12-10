import { z } from "zod/v4";
import { getGithubDeveloperStatus, githubDeveloperSshCommand, type GithubStatusCommandRunner } from "./github-developer-status.js";

const CLONE_TIMEOUT_MS = 5 * 60_000;
const GitHubUrlSchema = z.string().trim().min(1).max(512);

export function validateGitHubUrl(input: string):
  | { ok: true; owner: string; repo: string; htmlUrl: string; cloneUrl: string }
  | { ok: false; code: "invalid_repository_url"; message: string } {
  const parsed = GitHubUrlSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, code: "invalid_repository_url", message: "Repository URL must point to GitHub" };
  }
  const value = parsed.data;
  const patterns = [
    /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/,
    /^github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/,
    /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(value);
    if (!match) continue;
    const owner = match[1];
    const repo = match[2];
    if (!owner || !repo || owner.startsWith(".") || repo.startsWith(".")) break;
    return {
      ok: true,
      owner,
      repo,
      htmlUrl: `https://github.com/${owner}/${repo}`,
      cloneUrl: `git@github.com:${owner}/${repo}.git`,
    };
  }
  return { ok: false, code: "invalid_repository_url", message: "Repository URL must point to GitHub" };
}

export function createGithubProjectCloner(options: {
  homePath: string;
  runCommand: GithubStatusCommandRunner;
  env: NodeJS.ProcessEnv;
}) {
  async function cloneInto(url: string, destination: string, cwd: string, branch?: string): Promise<void> {
    await options.runCommand(
      "git",
      ["clone", ...(branch ? ["--branch", branch] : []), "--", url, destination],
      {
        cwd,
        timeout: CLONE_TIMEOUT_MS,
        env: {
          ...options.env,
          // Owner Git URL rewrites must not bypass the account and host checked above.
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_ALLOW_PROTOCOL: "ssh",
          GIT_SSH_COMMAND: githubDeveloperSshCommand(options.homePath),
          GIT_TERMINAL_PROMPT: "0",
        },
      },
    );
  }

  return {
    cloneInto,
    async cloneRepositoryToFolder(url: string, destination: string, parent: string): Promise<void> {
      const repository = validateGitHubUrl(url);
      if (!repository.ok) throw new Error("Invalid repository");
      const github = await getGithubDeveloperStatus(options);
      if (!github.authenticated || github.gitProtocol !== "ssh" || github.sshStatus !== "verified") {
        throw new Error("GitHub Developer connection unavailable");
      }
      await cloneInto(repository.cloneUrl, destination, parent);
    },
  };
}
