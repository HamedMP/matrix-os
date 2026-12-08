import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, opendir, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { SAFE_SLUG } from "../app-runtime/manifest-schema.js";
import { resolveWithinHome } from "../path-security.js";

/** Spec 2773 security: the only Git hosts a view installs from (exact match, https, no userinfo or port). */
export const GIT_HOST_ALLOWLIST: ReadonlySet<string> = new Set(["github.com", "gitlab.com", "codeberg.org", "bitbucket.org"]);
/** 45 s, so a preview finishes inside its 55 s API deadline (VIEW_PREVIEW_DEADLINE_MS) instead of outliving the request. */
export const GIT_FETCH_TIMEOUT_MS = 45_000;
export const GIT_FETCH_MAX_BYTES = 50 * 1024 * 1024;
export const MAX_PREBUILT_FILES = 5_000;
const SIZE_POLL_MS = 250;
const MAX_WALKED_ENTRIES = 100_000;
const REPO_PATH = /^\/[A-Za-z0-9_.-]{1,100}(?:\/[A-Za-z0-9_.-]{1,100}){1,3}$/;
const GIT_REF = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,100}$/;

export type GitFetchErrorCode = "refused" | "timeout" | "too_large" | "failed" | "aborted";
export class GitFetchError extends Error {
  constructor(readonly code: GitFetchErrorCode) {
    super(`Git fetch ${code}`);
    this.name = "GitFetchError";
  }
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new GitFetchError("aborted");
}

/** A Git URL a view may come from, or null. Never a redirect target, a local path or another protocol. */
export function parseGitSource(input: { git: string; ref?: string }): { url: string; ref: string | null } | null {
  // URL parsing folds `/../`, so dot segments and backslashes are refused in the raw text.
  if (input.git.length > 300 || /(?:^|[\/])\.{1,2}(?:[\/?#]|$)|\\|%2e|%2f/i.test(input.git)) return null;
  const url = URL.parse(input.git);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash) return null;
  if (!GIT_HOST_ALLOWLIST.has(url.hostname)) return null;
  if (!REPO_PATH.test(url.pathname)) return null;
  if (input.ref !== undefined && !GIT_REF.test(input.ref)) return null;
  return { url: `https://${url.hostname}${url.pathname}`, ref: input.ref ?? null };
}

/**
 * A local source: `~/apps/<appSlug>`, a real directory (not a symlink) whose
 * real path stays inside `~/apps`.
 */
export async function resolveLocalViewSource(homePath: string, appSlug: string): Promise<string> {
  if (!SAFE_SLUG.test(appSlug)) throw new GitFetchError("refused");
  const appsRoot = resolveWithinHome(homePath, "apps");
  const dir = appsRoot ? resolveWithinHome(appsRoot, appSlug) : null;
  if (!appsRoot || !dir) throw new GitFetchError("refused");
  try {
    const stat = await lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new GitFetchError("refused");
    const [realRoot, realDir] = await Promise.all([realpath(appsRoot), realpath(dir)]);
    if (!realDir.startsWith(realRoot + sep)) throw new GitFetchError("refused");
    return realDir;
  } catch (error: unknown) {
    if (error instanceof GitFetchError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new GitFetchError("refused");
    throw error;
  }
}

/** Resolve a directory in a private checkout without accepting directory aliases. */
export async function resolveGitCheckoutDirectory(root: string, path: string): Promise<string | null> {
  const resolved = resolveWithinHome(root, path);
  if (!resolved) throw new GitFetchError("refused");
  try {
    let current = root;
    const rootStat = await lstat(root);
    if (rootStat.isSymbolicLink()) throw new GitFetchError("refused");
    if (!rootStat.isDirectory()) return null;
    for (const component of relative(root, resolved).split(sep).filter(Boolean)) {
      current = join(current, component);
      const stat = await lstat(current);
      if (stat.isSymbolicLink()) throw new GitFetchError("refused");
      if (!stat.isDirectory()) return null;
    }
    const [realRoot, realDir] = await Promise.all([realpath(root), realpath(resolved)]);
    if (realDir !== join(realRoot, relative(root, resolved))) throw new GitFetchError("refused");
    return realDir;
  } catch (error: unknown) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

/** Every regular output file, sorted. Git metadata is excluded from static installs. */
export async function listPrebuiltFiles(checkout: string, output: string, signal?: AbortSignal): Promise<string[] | null> {
  const files: string[] = [];
  const pending = [""];
  let walked = 0;
  while (pending.length) {
    checkCancelled(signal);
    const rel = pending.pop()!;
    const dir = await resolveGitCheckoutDirectory(checkout, join(output, rel));
    if (!dir) return null;
    for await (const entry of await opendir(dir)) {
      checkCancelled(signal);
      if (++walked > MAX_WALKED_ENTRIES) throw new GitFetchError("too_large");
      if (!rel && entry.name === ".git") continue;
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile()) {
        files.push(path);
        if (files.length > MAX_PREBUILT_FILES) throw new GitFetchError("too_large");
      } else throw new GitFetchError("refused");
    }
  }
  return files.sort();
}

/** Digest the same bytes written into staging. Neither the walk nor copy follows file symlinks. */
export async function digestPrebuiltFiles(
  checkout: string, output: string, files: readonly string[], { staging, signal }: { staging?: string; signal?: AbortSignal } = {},
): Promise<string> {
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(64 * 1024);
  let total = 0;
  for (const file of files) {
    checkCancelled(signal);
    const parent = await resolveGitCheckoutDirectory(checkout, join(output, dirname(file)));
    if (!parent) throw new GitFetchError("refused");
    const source = await open(join(parent, basename(file)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: unknown) => {
      if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new GitFetchError("refused");
      throw error;
    });
    let target;
    try {
      const stat = await source.stat();
      if (!stat.isFile()) throw new GitFetchError("refused");
      if (total + stat.size > GIT_FETCH_MAX_BYTES) throw new GitFetchError("too_large");
      // The repository manifest is digested but the installer writes its own.
      if (staging && file !== "matrix.json") {
        const path = join(staging, file);
        await mkdir(dirname(path), { recursive: true });
        target = await open(path, "wx", stat.mode & 0o777);
      }
      hash.update(`${file}\0`);
      while (true) {
        const { bytesRead } = await source.read(buffer);
        checkCancelled(signal);
        if (!bytesRead) break;
        total += bytesRead;
        if (total > GIT_FETCH_MAX_BYTES) throw new GitFetchError("too_large");
        const bytes = buffer.subarray(0, bytesRead);
        hash.update(bytes);
        await target?.writeFile(bytes);
      }
      hash.update("\0");
    } finally {
      await Promise.all([source.close(), target?.close()]);
    }
  }
  return hash.digest("hex");
}

/** The clone command: shallow, no submodules, no hooks, no redirects, https only. */
export function gitCloneArgs(url: string, ref: string | null, dest: string): string[] {
  return [
    "-c", "core.hooksPath=/dev/null",
    "-c", "core.symlinks=false",
    "-c", "http.followRedirects=false",
    "-c", "protocol.allow=never",
    "-c", "protocol.https.allow=always",
    "-c", "submodule.recurse=false",
    "-c", "filter.lfs.smudge=",
    "-c", "filter.lfs.process=",
    "-c", "filter.lfs.required=false",
    "clone", "--depth", "1", "--no-tags", "--single-branch", "--no-recurse-submodules",
    ...(ref ? ["--branch", ref] : []),
    "--", url, dest,
  ];
}

/** No owner tokens, provider keys or git config reach git. */
function gitEnv(home: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "/bin/false",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_LFS_SKIP_SMUDGE: "1",
    LANG: "C",
  };
}

async function treeBytes(dir: string, limit: number, signal?: AbortSignal): Promise<number> {
  let total = 0;
  let walked = 0;
  const stack = [dir];
  while (stack.length > 0) {
    checkCancelled(signal);
    const current = stack.pop()!;
    let entries;
    try {
      if (!(await lstat(current)).isDirectory()) continue;
      entries = await readdir(current, { withFileTypes: true });
    }
    catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries) {
      checkCancelled(signal);
      if (++walked > MAX_WALKED_ENTRIES) return Number.POSITIVE_INFINITY;
      const path = join(current, entry.name);
      if (entry.isDirectory()) stack.push(path);
      else if (entry.isFile()) {
        try { total += (await lstat(path)).size; }
        catch (error: unknown) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        if (total > limit) return total;
      }
    }
  }
  return total;
}

function run(
  gitPath: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number,
  signal?: AbortSignal, watch?: { dir: string; maxBytes: number },
): Promise<string> {
  checkCancelled(signal);
  return new Promise((resolve, reject) => {
    // Its own process group, so a kill also stops git-remote-https and index-pack.
    const child = spawn(gitPath, args, { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let stdout = "";
    let failure: GitFetchErrorCode | null = null;
    let settled = false;
    const killGroup = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch (error: unknown) {
        // ESRCH: the group already exited.
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") console.warn("[views] git kill failed", (error as NodeJS.ErrnoException).code ?? "UnknownError");
      }
    };
    const stop = (code: GitFetchErrorCode) => {
      if (settled || failure) return;
      failure = code;
      killGroup();
    };
    const onAbort = () => stop("aborted");
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    let polling = false;
    const poll = watch ? setInterval(() => {
      if (polling || failure) return;
      polling = true;
      treeBytes(watch.dir, watch.maxBytes, signal).then(
        (bytes) => { if (bytes > watch.maxBytes) stop("too_large"); },
        (error: unknown) => {
          if (!settled && !failure) console.warn("[views] git size check failed", error instanceof Error ? error.name : "UnknownError");
        },
      ).finally(() => { polling = false; });
    }, SIZE_POLL_MS) : null;
    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      signal?.removeEventListener("abort", onAbort);
      outcome();
    };
    child.stdout.on("data", (chunk: Buffer) => { if (stdout.length < 4096) stdout += chunk.toString("utf8"); });
    // stderr is drained and dropped: it can echo remote text, which never reaches a client.
    child.stderr.resume();
    child.on("error", (error) => {
      console.warn("[views] git process failed", (error as NodeJS.ErrnoException).code ?? error.name);
      // Failed spawns have no process to reap. Every started child is awaited.
      if (!child.pid) settle(() => reject(new GitFetchError(failure ?? "failed")));
      else stop("failed");
    });
    child.on("close", (code) => {
      settle(() => {
        if (failure) reject(new GitFetchError(failure));
        else if (code !== 0) reject(new GitFetchError("failed"));
        else resolve(stdout);
      });
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

export interface GitFetchResult { dir: string; sha: string; cleanup(): Promise<void> }

/**
 * Clones an allowlisted Git source into a fresh temp directory and pins its
 * commit. Killed on abort, at 45 s, or at 50 MB. After Git exits, the
 * directory is removed on failure or by `cleanup()` after installation.
 */
export async function fetchGitViewSource(
  input: { git: string; ref?: string },
  options: {
    gitPath?: string; timeoutMs?: number; maxBytes?: number; tempRoot?: string;
    onStagingDirectory?: (path: string) => void; signal?: AbortSignal;
  } = {},
): Promise<GitFetchResult> {
  const { signal } = options;
  checkCancelled(signal);
  const source = parseGitSource(input);
  if (!source) throw new GitFetchError("refused");
  const root = await mkdtemp(join(options.tempRoot ?? tmpdir(), "matrix-view-src-"));
  const cleanup = () => rm(root, { recursive: true, force: true });
  const dest = join(root, "src");
  const home = join(root, "home");
  try {
    options.onStagingDirectory?.(root);
    await mkdir(home, { mode: 0o700 });
    const gitPath = options.gitPath ?? "git";
    const timeoutMs = Math.min(options.timeoutMs ?? GIT_FETCH_TIMEOUT_MS, GIT_FETCH_TIMEOUT_MS);
    const maxBytes = Math.min(options.maxBytes ?? GIT_FETCH_MAX_BYTES, GIT_FETCH_MAX_BYTES);
    await run(gitPath, gitCloneArgs(source.url, source.ref, dest), gitEnv(home), timeoutMs, signal, { dir: dest, maxBytes });
    if ((await treeBytes(dest, maxBytes, signal)) > maxBytes) throw new GitFetchError("too_large");
    const sha = (await run(gitPath, ["-C", dest, "rev-parse", "HEAD"], gitEnv(home), 10_000, signal)).trim();
    checkCancelled(signal);
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new GitFetchError("failed");
    return { dir: dest, sha, cleanup };
  } catch (error: unknown) {
    await cleanup();
    throw error;
  }
}
