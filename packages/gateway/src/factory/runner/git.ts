/**
 * Git on an employee computer (spec 2730 "Runner" 2, 5): one clone per repo
 * under `~/projects/<name>` (`<owner>__<name>` when another repo holds that name), one worktree per run under `~/factory/worktrees/`
 * on branch `factory/<run-id>-<slug>`, pushes with `--force-with-lease`.
 *
 * The one-repo GitHub token is held in memory: it reaches git only through the
 * child's environment, read by a github.com-only credential helper (repo hooks off), never argv or
 * disk. Every step has a timeout (30 s; clone and fetch 5 min).
 */
import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { FactoryError, GitRefSchema, GithubRepoSchema, RunIdSchema } from "@matrix-os/contracts/factory";
import { withoutPlatformCredentials } from "./child-env.js";

const STEP_TIMEOUT_MS = 30_000;
const LONG_TIMEOUT_MS = 5 * 60_000;
const MAX_OUTPUT = 4 * 1024 * 1024;
const TOKEN_ENV = "MATRIX_FACTORY_GIT_TOKEN";
// Reads the token from the environment of this one git process.
const CREDENTIAL_HELPER = `!f() { test "$1" = get || exit 0; echo username=x-access-token; echo "password=$${TOKEN_ENV}"; }; f`;

export class FactoryGitError extends Error {
  constructor(readonly step: string, readonly stderrTail: string) {
    super(`git ${step} failed`);
    this.name = "FactoryGitError";
  }
}

export interface GitRunResult { stdout: string; stderr: string }
export type GitRunner = (args: string[], options: { cwd: string; timeoutMs: number; env: Record<string, string> }) => Promise<GitRunResult>;

const defaultRunner: GitRunner = (args, options) => new Promise((resolvePromise, reject) => {
  execFile("git", args, {
    cwd: options.cwd, timeout: options.timeoutMs, maxBuffer: MAX_OUTPUT, killSignal: "SIGKILL",
    env: { ...withoutPlatformCredentials(process.env), ...options.env },
  }, (error, stdout, stderr) => {
    if (error) {
      reject(new FactoryGitError(args.find((arg) => !arg.startsWith("-") && !arg.includes("=")) ?? "command", String(stderr).slice(-2000)));
      return;
    }
    resolvePromise({ stdout: String(stdout), stderr: String(stderr) });
  });
});

/** A short branch slug from a card title: lowercase ascii words, ≤ 40 characters. */
export function branchSlug(title: string): string {
  const slug = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "");
  return slug || "change";
}

export function factoryBranchName(runId: string, title: string): string {
  return GitRefSchema.parse(`factory/${RunIdSchema.parse(runId)}-${branchSlug(title)}`);
}

export interface DiffStats {
  files: number;
  additions: number;
  deletions: number;
  touchesWorkflows: boolean;
}

export interface FactoryGitOptions {
  homePath: string;
  /** Remote URL for a repo; defaults to GitHub over HTTPS. Tests point it at a local bare repo. */
  remoteUrl?: (repo: string) => string;
  runGit?: GitRunner;
  /** Commit identity for runner-made commits (none in Phase 1; agents commit as configured on the computer). */
}

export function createFactoryGit(options: FactoryGitOptions) {
  const home = resolve(options.homePath);
  const remoteUrl = options.remoteUrl ?? ((repo: string) => `https://github.com/${repo}.git`);
  const run = options.runGit ?? defaultRunner;

  const baseEnv: Record<string, string> = { GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GCM_INTERACTIVE: "never" };
  function git(cwd: string, args: string[], input: { token?: string; timeoutMs?: number } = {}): Promise<GitRunResult> {
    const auth = input.token ? ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "protocol.ext.allow=never", "-c", "credential.helper=", "-c", `credential.https://github.com.helper=${CREDENTIAL_HELPER}`] : [];
    return run([...auth, ...args], {
      cwd,
      timeoutMs: input.timeoutMs ?? STEP_TIMEOUT_MS,
      env: { ...baseEnv, ...(input.token ? { [TOKEN_ENV]: input.token } : {}) },
    });
  }

  function sameRemote(actual: string, repo: string): boolean {
    const normalize = (url: string) => url.trim().replace(/\.git$/i, "").replace(/\/+$/, "").toLowerCase();
    return normalize(actual) === normalize(remoteUrl(repo));
  }

  /**
   * `~/projects/<name>`, unless that clone belongs to another repo with the same
   * name (`a/app` and `b/app`): then `~/projects/<owner>__<name>`.
   */
  async function clonePath(repo: string): Promise<string> {
    const [owner, name] = GithubRepoSchema.parse(repo).split("/") as [string, string];
    // The fallback can be another repo's primary name (`c/b__app`), so both candidates must match the remote.
    for (const path of [join(home, "projects", name), join(home, "projects", `${owner}__${name}`)]) {
      if (!await exists(path)) return path;
      try {
        const { stdout } = await git(path, ["config", "--get", "remote.origin.url"]);
        if (sameRemote(stdout, repo)) return path;
      } catch (error: unknown) {
        if (!(error instanceof FactoryGitError)) throw error;
      }
    }
    throw new FactoryGitError("clone", "both clone folders belong to other repositories");
  }

  function worktreePath(runId: string): string {
    return join(home, "factory", "worktrees", RunIdSchema.parse(runId));
  }

  async function exists(path: string): Promise<boolean> {
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink()) throw new FactoryError("internal_error", 500);
      return true;
    } catch (error: unknown) {
      if ((error as { code?: unknown }).code === "ENOENT") return false;
      throw error;
    }
  }

  async function remoteHasBranch(cwd: string, branch: string): Promise<string | null> {
    try {
      const { stdout } = await git(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]);
      return stdout.trim() || null;
    } catch (error: unknown) {
      if (error instanceof FactoryGitError) return null;
      throw error;
    }
  }

  /** Keep stage folders out of commits: `.matrix/` in the clone's shared exclude file. */
  async function excludeStageFiles(cwd: string): Promise<void> {
    const { stdout } = await git(cwd, ["rev-parse", "--git-path", "info/exclude"]);
    const relative = stdout.trim();
    const file = isAbsolute(relative) ? relative : join(cwd, relative);
    let current = "";
    try { current = await readFile(file, "utf8"); }
    catch (error: unknown) {
      if ((error as { code?: unknown }).code !== "ENOENT") throw error;
      await mkdir(join(file, ".."), { recursive: true });
    }
    if (!current.split("\n").includes(".matrix/")) await writeFile(file, `${current}${current && !current.endsWith("\n") ? "\n" : ""}.matrix/\n`);
  }

  return {
    clonePath,
    worktreePath,
    /** Clone once, then fetch. */
    async ensureClone(repo: string, token?: string): Promise<string> {
      const path = await clonePath(repo);
      if (!await exists(path)) {
        await mkdir(join(home, "projects"), { recursive: true });
        await git(join(home, "projects"), ["clone", "--no-checkout", remoteUrl(repo), path], { token, timeoutMs: LONG_TIMEOUT_MS });
      } else {
        await git(path, ["fetch", "--prune", "origin"], { token, timeoutMs: LONG_TIMEOUT_MS });
      }
      await excludeStageFiles(path);
      return path;
    },
    /**
     * The run's worktree on its branch: a new branch from `origin/<baseRef>` on the
     * first implement, else the branch's remote head (stages may run on other computers).
     */
    async prepareWorktree(input: { repo: string; runId: string; title: string; branch: string | null; baseRef: string; token?: string }): Promise<{ path: string; branch: string; created: boolean; startSha: string }> {
      const clone = await this.ensureClone(input.repo, input.token);
      const baseRef = GitRefSchema.parse(input.baseRef);
      const branch = input.branch ? GitRefSchema.parse(input.branch) : factoryBranchName(input.runId, input.title);
      const path = worktreePath(input.runId);
      const remoteHead = await remoteHasBranch(clone, branch);
      const start = remoteHead ? `origin/${branch}` : `origin/${baseRef}`;
      if (!await exists(path)) {
        await mkdir(join(home, "factory", "worktrees"), { recursive: true });
        await git(clone, ["worktree", "add", "--force", "-B", branch, path, start]);
      } else {
        await git(path, ["checkout", "-B", branch, start]);
        await git(path, ["reset", "--hard", start]);
        await git(path, ["clean", "-fd"]);
      }
      const startSha = (await git(path, ["rev-parse", "HEAD"])).stdout.trim();
      return { path, branch, created: !remoteHead, startSha };
    },
    async headSha(path: string): Promise<string> {
      return (await git(path, ["rev-parse", "HEAD"])).stdout.trim();
    },
    async commitsSince(path: string, sha: string): Promise<number> {
      return Number((await git(path, ["rev-list", "--count", `${sha}..HEAD`])).stdout.trim()) || 0;
    },
    /** The branch's change against the base, as the PR will show it. */
    async diffStats(path: string, baseRef: string): Promise<DiffStats> {
      const { stdout } = await git(path, ["diff", "--numstat", "-z", `origin/${GitRefSchema.parse(baseRef)}...HEAD`]);
      const stats: DiffStats = { files: 0, additions: 0, deletions: 0, touchesWorkflows: false };
      // -z: "<add>\t<del>\t<path>\0" or, for renames, "<add>\t<del>\t\0<old>\0<new>\0".
      const parts = stdout.split("\0");
      for (let index = 0; index < parts.length; index += 1) {
        const entry = parts[index]!;
        if (!entry) continue;
        const match = /^(-|\d+)\t(-|\d+)\t(.*)$/.exec(entry);
        if (!match) continue;
        const paths = match[3] ? [match[3]] : [parts[index + 1] ?? "", parts[index + 2] ?? ""];
        if (!match[3]) index += 2;
        stats.files += 1;
        stats.additions += match[1] === "-" ? 0 : Number(match[1]);
        stats.deletions += match[2] === "-" ? 0 : Number(match[2]);
        if (paths.some((file) => file.startsWith(".github/workflows/"))) stats.touchesWorkflows = true;
      }
      return stats;
    },
    /** Push HEAD to the branch, only if the remote is still where this stage started (or absent). */
    async push(input: { path: string; branch: string; expectedRemoteSha: string | null; token?: string }): Promise<void> {
      const branch = GitRefSchema.parse(input.branch);
      const lease = `--force-with-lease=refs/heads/${branch}:${input.expectedRemoteSha ?? ""}`;
      await git(input.path, ["push", lease, "origin", `HEAD:refs/heads/${branch}`], { token: input.token, timeoutMs: LONG_TIMEOUT_MS });
    },
    async remoteBranchSha(path: string, branch: string): Promise<string | null> {
      return remoteHasBranch(path, GitRefSchema.parse(branch));
    },
    /** Remove a run's worktree (7 days after the run ended). */
    async removeWorktree(repo: string, runId: string): Promise<void> {
      const path = worktreePath(runId);
      if (!await exists(path)) return;
      const clone = await clonePath(repo);
      if (await exists(clone)) {
        try {
          await git(clone, ["worktree", "remove", "--force", path]);
          return;
        } catch (error: unknown) {
          if (!(error instanceof FactoryGitError)) throw error;
        }
      }
      await rm(path, { recursive: true, force: true });
    },
  };
}

export type FactoryGit = ReturnType<typeof createFactoryGit>;
