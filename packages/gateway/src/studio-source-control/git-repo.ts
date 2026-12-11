import { lstat, open, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  STUDIO_SOURCE_CONTROL_MAX_DIFF_LINES,
  STUDIO_SOURCE_CONTROL_MAX_FILES,
  STUDIO_SOURCE_CONTROL_MAX_LINE,
  type StudioSourceControlDiff,
  type StudioSourceControlErrorCode,
  type StudioSourceControlFile,
  type StudioSourceControlPullRequest,
  type StudioSourceControlStatus,
} from "@matrix-os/contracts/studio";
import { githubOwnerEnvironment } from "../github-owner-environment.js";
import { runBounded, type BoundedLimits } from "./run-bounded.js";

/** A failure the client may show by code; details stay in the gateway log. */
export class SourceControlError extends Error {
  constructor(readonly code: StudioSourceControlErrorCode) {
    super(code);
    this.name = "SourceControlError";
  }
}

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const LOCAL_TIMEOUT_MS = 15_000;
const COMMIT_TIMEOUT_MS = 120_000;
const NETWORK_TIMEOUT_MS = 60_000;
const STATUS_BYTES = 2 * 1024 * 1024;
const DIFF_BYTES = 2 * 1024 * 1024;
const SMALL_BYTES = 64 * 1024;
const UNTRACKED_COUNT_BYTES = 256 * 1024;
const UNTRACKED_COUNTED_FILES = 200;
/** What a commit message draft may read (WS-5 re-checks it). */
const DRAFT_DIFF_BYTES = 64 * 1024;
const MAX_LOCKS = 64;
const MAX_QUEUE = 4;

interface GitResult { code: number; stdout: string; stderr: string; truncated: boolean }
interface Entry { path: string; orig?: string; status: StudioSourceControlFile["status"] }
interface ParsedStatus { branch: string; upstream: string | null; ahead: number; behind: number; hasHead: boolean; entries: Entry[] }

/** `git status --porcelain=v2 --branch -z`: branch headers and one entry per changed path. */
export function parsePorcelainV2(text: string): ParsedStatus {
  const parts = text.split("\0");
  const out: ParsedStatus = { branch: "detached", upstream: null, ahead: 0, behind: 0, hasHead: true, entries: [] };
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (part.startsWith("# branch.oid ")) out.hasHead = part.slice(13) !== "(initial)";
    else if (part.startsWith("# branch.head ")) out.branch = part.slice(14) === "(detached)" ? "detached" : part.slice(14);
    else if (part.startsWith("# branch.upstream ")) out.upstream = part.slice(18);
    else if (part.startsWith("# branch.ab ")) {
      const match = /^\+(\d+) -(\d+)$/.exec(part.slice(12));
      if (match) { out.ahead = Number(match[1]); out.behind = Number(match[2]); }
    } else if (part.startsWith("1 ") || part.startsWith("u ")) {
      const fields = part.split(" ");
      const xy = fields[1]!;
      const path = fields.slice(part.startsWith("1 ") ? 8 : 10).join(" ");
      out.entries.push({ path, status: xy.includes("D") ? "D" : xy[0] === "A" ? "A" : "M" });
    } else if (part.startsWith("2 ")) {
      const path = part.split(" ").slice(9).join(" ");
      out.entries.push({ path, orig: parts[i + 1], status: "R" });
      i += 1;
    } else if (part.startsWith("? ")) {
      out.entries.push({ path: part.slice(2), status: "U" });
    }
  }
  return out;
}

/** `git diff --numstat -z --no-renames`: additions and deletions per path; binary counts as 0. */
export function parseNumstat(text: string): Map<string, { additions: number; deletions: number }> {
  const counts = new Map<string, { additions: number; deletions: number }>();
  for (const record of text.split("\0")) {
    const match = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(record);
    if (!match) continue;
    counts.set(match[3]!, { additions: match[1] === "-" ? 0 : Number(match[1]), deletions: match[2] === "-" ? 0 : Number(match[2]) });
  }
  return counts;
}

/** Unified diff → hunks with line numbers, capped at `maxLines`; binary diffs carry no hunks. */
export function parseUnifiedDiff(path: string, text: string, maxLines = STUDIO_SOURCE_CONTROL_MAX_DIFF_LINES): StudioSourceControlDiff {
  const hunks: StudioSourceControlDiff["hunks"] = [];
  let truncated = /^Binary files .* differ$/m.test(text);
  let lineCount = 0;
  let oldLine = 0;
  let newLine = 0;
  for (const raw of text.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      hunks.push({ header: raw.slice(0, STUDIO_SOURCE_CONTROL_MAX_LINE), lines: [] });
      continue;
    }
    const hunk = hunks.at(-1);
    if (!hunk || raw.length === 0 || raw.startsWith("\\")) continue;
    if (lineCount >= maxLines) { truncated = true; break; }
    const text = raw.slice(1, 1 + STUDIO_SOURCE_CONTROL_MAX_LINE);
    if (raw[0] === "+") { hunk.lines.push({ kind: "add", oldLine: null, newLine, text }); newLine += 1; }
    else if (raw[0] === "-") { hunk.lines.push({ kind: "del", oldLine, newLine: null, text }); oldLine += 1; }
    else if (raw[0] === " ") { hunk.lines.push({ kind: "context", oldLine, newLine, text }); oldLine += 1; newLine += 1; }
    else continue;
    lineCount += 1;
  }
  return { path, hunks, truncated };
}

interface LockState { tail: Promise<void>; depth: number }

interface StudioSourceControlDiffOptions {
  /** Automatic previews skip fsmonitor and textconv and use a literal file path. Other Git conversion rules still apply. */
  readOnlyPreview?: boolean;
}

type GitOptions = BoundedLimits & StudioSourceControlDiffOptions;

export interface StudioSourceControl {
  status(projectDir: string): Promise<StudioSourceControlStatus>;
  diff(projectDir: string, path: string, options?: StudioSourceControlDiffOptions): Promise<StudioSourceControlDiff>;
  commit(projectDir: string, message: string, paths?: readonly string[]): Promise<{ commitId: string }>;
  /** The unified diff a commit of these paths (all when unnamed) would take, for a message draft; too_large past 64 KiB. */
  commitDiff(projectDir: string, paths?: readonly string[]): Promise<string>;
  push(projectDir: string): Promise<void>;
  pull(projectDir: string): Promise<void>;
  /** The checked-out branch ("detached" when none) and whether the repo has a remote. */
  branchInfo(projectDir: string): Promise<{ branch: string; hasRemote: boolean }>;
  /** Pushes the branch if needed, then opens a draft PR on `owner/repo` with the owner's `gh`. */
  createPullRequest(projectDir: string, github: { owner: string; repo: string }): Promise<StudioSourceControlPullRequest>;
}

const GITHUB_NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const PR_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/(\d{1,8})$/;

/**
 * Git for Studio Source control, run as the owner (their `~/.gitconfig` and GitHub login, never gateway
 * credentials). Every command has a timeout and an output cap; writes to one repo are serialized.
 */
export function createStudioSourceControl(options: { homePath: string; gitCommand?: string; ghCommand?: string }): StudioSourceControl {
  const env: NodeJS.ProcessEnv = { ...githubOwnerEnvironment(resolve(options.homePath)), GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", GH_PROMPT_DISABLED: "1" };
  const gitCommand = options.gitCommand ?? "git";
  const ghCommand = options.ghCommand ?? "gh";
  const locks = new Map<string, LockState>();

  function git(cwd: string, args: readonly string[], options?: GitOptions): Promise<GitResult> {
    const preview = options?.readOnlyPreview ? ["-c", "core.fsmonitor=false", "--literal-pathspecs"] : [];
    return exec(gitCommand, ["-c", "core.quotepath=off", "-c", "color.ui=false", ...preview, ...args], cwd, options);
  }

  function exec(command: string, args: readonly string[], cwd: string, limits: BoundedLimits = {}): Promise<GitResult> {
    return runBounded(command, args, cwd, env, { timeoutMs: limits.timeoutMs ?? LOCAL_TIMEOUT_MS, maxBytes: limits.maxBytes ?? SMALL_BYTES });
  }

  async function must(cwd: string, args: readonly string[], options?: GitOptions): Promise<GitResult> {
    const result = await git(cwd, args, options);
    if (result.code !== 0) {
      console.warn("[studio-source-control] git failed", args[0], result.code);
      throw new SourceControlError("unavailable");
    }
    return result;
  }

  /** The project folder must be the top of its own work tree (a folder inside the home repo is not). */
  async function repoRoot(projectDir: string, options?: StudioSourceControlDiffOptions): Promise<string> {
    const real = await realpath(projectDir).catch((error: unknown) => {
      console.warn("[studio-source-control] project folder unreadable", error instanceof Error ? error.name : typeof error);
      throw new SourceControlError("not_a_project");
    });
    const top = await git(real, ["rev-parse", "--show-toplevel"], options);
    if (top.code !== 0) throw new SourceControlError("not_a_repository");
    const topReal = await realpath(top.stdout.trim()).catch((error: unknown) => {
      console.warn("[studio-source-control] work tree unreadable", error instanceof Error ? error.name : typeof error);
      throw new SourceControlError("not_a_repository");
    });
    if (topReal !== real) throw new SourceControlError("not_a_repository");
    return real;
  }

  async function withLock<T>(key: string, run: () => Promise<T>): Promise<T> {
    let state = locks.get(key);
    if (!state && locks.size >= MAX_LOCKS) throw new SourceControlError("busy");
    if (!state) { state = { tail: Promise.resolve(), depth: 0 }; locks.set(key, state); }
    if (state.depth >= MAX_QUEUE) throw new SourceControlError("busy");
    let release!: () => void;
    const released = new Promise<void>((resolveRelease) => { release = resolveRelease; });
    const previous = state.tail;
    state.depth += 1;
    state.tail = previous.then(() => released);
    await previous;
    try {
      return await run();
    } finally {
      release();
      state.depth -= 1;
      if (state.depth === 0 && locks.get(key) === state) locks.delete(key);
    }
  }

  async function readStatus(root: string, options?: StudioSourceControlDiffOptions): Promise<ParsedStatus> {
    const result = await must(root, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], { ...options, maxBytes: STATUS_BYTES });
    return parsePorcelainV2(result.stdout);
  }

  async function countLines(root: string, path: string): Promise<number> {
    const full = join(root, path);
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(full);
    } catch (error: unknown) {
      // Deleted between status and count: it then has no lines to show.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw error;
    }
    if (!info.isFile()) return 0;
    const handle = await open(full, "r");
    try {
      const buffer = Buffer.alloc(Math.min(info.size, UNTRACKED_COUNT_BYTES));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const slice = buffer.subarray(0, bytesRead);
      if (slice.includes(0)) return 0;
      let lines = 0;
      for (const byte of slice) if (byte === 10) lines += 1;
      return lines + (bytesRead > 0 && slice[bytesRead - 1] !== 10 && bytesRead === info.size ? 1 : 0);
    } finally {
      await handle.close();
    }
  }

  async function status(projectDir: string): Promise<StudioSourceControlStatus> {
    const root = await repoRoot(projectDir);
    const parsed = await readStatus(root);
    const numstat = parseNumstat((await must(root, ["diff", "--numstat", "-z", "--no-renames", parsed.hasHead ? "HEAD" : EMPTY_TREE], { maxBytes: STATUS_BYTES })).stdout);
    const remotes = (await must(root, ["remote"])).stdout.trim();
    const entries = parsed.entries.slice(0, STUDIO_SOURCE_CONTROL_MAX_FILES).sort((a, b) => a.path.localeCompare(b.path));
    let counted = 0;
    const files: StudioSourceControlFile[] = [];
    for (const entry of entries) {
      if (entry.status === "U") {
        const additions = counted < UNTRACKED_COUNTED_FILES ? await countLines(root, entry.path) : 0;
        counted += 1;
        files.push({ path: entry.path, status: "U", additions, deletions: 0 });
        continue;
      }
      const own = numstat.get(entry.path);
      const orig = entry.orig ? numstat.get(entry.orig) : undefined;
      files.push({ path: entry.path, status: entry.status, additions: own?.additions ?? 0, deletions: (own?.deletions ?? 0) + (orig?.deletions ?? 0) });
    }
    return {
      branch: parsed.branch.slice(0, 255),
      base: parsed.upstream ? parsed.upstream.slice(0, 255) : null,
      ahead: parsed.ahead,
      behind: parsed.behind,
      files,
      truncated: parsed.entries.length > STUDIO_SOURCE_CONTROL_MAX_FILES,
      hasRemote: remotes.length > 0,
    };
  }

  async function diff(projectDir: string, path: string, options?: StudioSourceControlDiffOptions): Promise<StudioSourceControlDiff> {
    const root = await repoRoot(projectDir, options);
    const parsed = await readStatus(root, options);
    const entry = parsed.entries.find((candidate) => candidate.path === path);
    if (!entry) throw new SourceControlError("invalid_request");
    const diffFlags = ["--no-ext-diff", ...(options?.readOnlyPreview ? ["--no-textconv"] : [])];
    const args = entry.status === "U"
      ? ["diff", "--no-index", ...diffFlags, "-U3", "--", "/dev/null", entry.path]
      : ["diff", ...diffFlags, "--no-renames", "-U3", parsed.hasHead ? "HEAD" : EMPTY_TREE, "--", entry.path];
    const result = await git(root, args, { ...options, maxBytes: DIFF_BYTES });
    // `--no-index` exits 1 when the files differ, which they always do here.
    if (result.code !== 0 && !(entry.status === "U" && result.code === 1)) {
      console.warn("[studio-source-control] diff failed", result.code);
      throw new SourceControlError("unavailable");
    }
    const out = parseUnifiedDiff(entry.path, result.stdout);
    return result.truncated ? { ...out, truncated: true } : out;
  }

  async function commit(projectDir: string, message: string, paths?: readonly string[]): Promise<{ commitId: string }> {
    const root = await repoRoot(projectDir);
    return withLock(root, async () => {
      const parsed = await readStatus(root);
      if (parsed.entries.length === 0) throw new SourceControlError("nothing_to_commit");
      const byPath = new Map(parsed.entries.map((entry) => [entry.path, entry]));
      const chosen = paths ? paths.map((path) => byPath.get(path)) : parsed.entries;
      if (chosen.some((entry) => !entry)) throw new SourceControlError("invalid_request");
      const pathspec = [...new Set((chosen as Entry[]).flatMap((entry) => (entry.orig ? [entry.orig, entry.path] : [entry.path])))];
      await must(root, ["add", "-A", "--", ...pathspec]);
      const result = await git(root, ["commit", "-q", "-m", message, "--", ...pathspec], { timeoutMs: COMMIT_TIMEOUT_MS });
      if (result.code !== 0) {
        if (/tell me who you are|empty ident|unable to auto-detect email/i.test(result.stderr)) throw new SourceControlError("identity_missing");
        if (/nothing to commit|no changes added/i.test(result.stdout + result.stderr)) throw new SourceControlError("nothing_to_commit");
        console.warn("[studio-source-control] commit failed", result.code);
        throw new SourceControlError("unavailable");
      }
      return { commitId: (await must(root, ["rev-parse", "HEAD"])).stdout.trim() };
    });
  }

  async function commitDiff(projectDir: string, paths?: readonly string[]): Promise<string> {
    const root = await repoRoot(projectDir);
    const parsed = await readStatus(root);
    if (parsed.entries.length === 0) throw new SourceControlError("nothing_to_commit");
    const byPath = new Map(parsed.entries.map((entry) => [entry.path, entry]));
    const chosen = paths ? paths.map((path) => byPath.get(path)) : parsed.entries;
    if (chosen.some((entry) => !entry)) throw new SourceControlError("invalid_request");
    const entries = chosen as Entry[];
    const parts: string[] = [];
    let bytes = 0;
    const take = (result: GitResult) => {
      bytes += Buffer.byteLength(result.stdout);
      if (result.truncated || bytes > DRAFT_DIFF_BYTES) throw new SourceControlError("too_large");
      parts.push(result.stdout);
    };
    const tracked = [...new Set(entries.filter((entry) => entry.status !== "U").flatMap((entry) => (entry.orig ? [entry.orig, entry.path] : [entry.path])))];
    if (tracked.length > 0) {
      const result = await git(root, ["diff", "--no-ext-diff", "-U3", parsed.hasHead ? "HEAD" : EMPTY_TREE, "--", ...tracked], { maxBytes: DRAFT_DIFF_BYTES + 1 });
      if (result.code !== 0) {
        console.warn("[studio-source-control] draft diff failed", result.code);
        throw new SourceControlError("unavailable");
      }
      take(result);
    }
    for (const entry of entries.filter((candidate) => candidate.status === "U")) {
      const result = await git(root, ["diff", "--no-index", "--no-ext-diff", "-U3", "--", "/dev/null", entry.path], { maxBytes: DRAFT_DIFF_BYTES + 1 });
      // `--no-index` exits 1 when the files differ, which they always do here.
      if (result.code !== 0 && result.code !== 1) {
        console.warn("[studio-source-control] draft diff failed", result.code);
        throw new SourceControlError("unavailable");
      }
      take(result);
    }
    return parts.join("");
  }

  /** Push the branch (setting its upstream the first time). Call inside the repo's lock. */
  async function pushLocked(root: string, parsed: ParsedStatus): Promise<void> {
    const remotes = (await must(root, ["remote"])).stdout.split("\n").map((name) => name.trim()).filter(Boolean);
    if (remotes.length === 0 || parsed.branch === "detached") throw new SourceControlError("no_remote");
    const target = remotes.includes("origin") ? "origin" : remotes[0]!;
    const args = parsed.upstream ? ["push", "--porcelain"] : ["push", "--porcelain", "-u", target, "HEAD"];
    const result = await git(root, args, { timeoutMs: NETWORK_TIMEOUT_MS });
    if (result.code !== 0) {
      if (/\[rejected\]|non-fast-forward|fetch first/i.test(result.stdout + result.stderr)) throw new SourceControlError("push_rejected");
      console.warn("[studio-source-control] push failed", result.code);
      throw new SourceControlError("unavailable");
    }
  }

  async function push(projectDir: string): Promise<void> {
    const root = await repoRoot(projectDir);
    await withLock(root, async () => pushLocked(root, await readStatus(root)));
  }

  async function branchInfo(projectDir: string): Promise<{ branch: string; hasRemote: boolean }> {
    const root = await repoRoot(projectDir);
    const parsed = await readStatus(root);
    return { branch: parsed.branch, hasRemote: (await must(root, ["remote"])).stdout.trim().length > 0 };
  }

  async function createPullRequest(projectDir: string, github: { owner: string; repo: string }): Promise<StudioSourceControlPullRequest> {
    if (!GITHUB_NAME.test(github.owner) || !GITHUB_NAME.test(github.repo)) throw new SourceControlError("github_unavailable");
    const root = await repoRoot(projectDir);
    return withLock(root, async () => {
      const parsed = await readStatus(root);
      // gh would otherwise ask to push the branch first, and it cannot ask here.
      if (!parsed.upstream || parsed.ahead > 0) await pushLocked(root, parsed);
      else if ((await must(root, ["remote"])).stdout.trim().length === 0) throw new SourceControlError("no_remote");
      const title = (await must(root, ["log", "-1", "--format=%s"])).stdout.trim().slice(0, 300);
      let result: GitResult;
      try {
        result = await exec(ghCommand, ["pr", "create", "--repo", `${github.owner}/${github.repo}`, "--head", parsed.branch, "--draft", "--fill"], root, { timeoutMs: NETWORK_TIMEOUT_MS });
      } catch (error: unknown) {
        console.warn("[studio-source-control] gh unavailable", (error as NodeJS.ErrnoException)?.code ?? (error instanceof Error ? error.name : typeof error));
        throw new SourceControlError("github_unavailable");
      }
      if (result.code !== 0) {
        if (/already exists/i.test(result.stderr)) throw new SourceControlError("pull_request_exists");
        if (/auth login|not logged in|authentication|HTTP 401|could not resolve to a repository/i.test(result.stderr)) throw new SourceControlError("github_unavailable");
        console.warn("[studio-source-control] gh pr create failed", result.code);
        throw new SourceControlError("unavailable");
      }
      const url = result.stdout.split("\n").map((line) => line.trim()).reverse().find((line) => PR_URL.test(line));
      if (!url) {
        console.warn("[studio-source-control] gh pr create answered without a PR link");
        throw new SourceControlError("unavailable");
      }
      return { number: Number(PR_URL.exec(url)![1]), title, url, draft: true };
    });
  }

  async function pull(projectDir: string): Promise<void> {
    const root = await repoRoot(projectDir);
    await withLock(root, async () => {
      const parsed = await readStatus(root);
      if (!parsed.upstream) throw new SourceControlError("no_remote");
      const result = await git(root, ["pull", "--ff-only", "--no-rebase", "-q"], { timeoutMs: NETWORK_TIMEOUT_MS });
      if (result.code !== 0) {
        if (/not possible to fast-forward|diverg|would be overwritten|conflict/i.test(result.stderr)) throw new SourceControlError("pull_conflict");
        console.warn("[studio-source-control] pull failed", result.code);
        throw new SourceControlError("unavailable");
      }
    });
  }

  return { status, diff, commit, commitDiff, push, pull, branchInfo, createPullRequest };
}
