import { realpath } from "node:fs/promises";
import { relative, resolve, sep, isAbsolute } from "node:path";
import { StudioPrFactSchema, type StudioPrFact } from "@matrix-os/contracts/studio";
import { githubOwnerEnvironment } from "../github-owner-environment.js";
import { resolveWithinHome } from "../path-security.js";
import { runBounded } from "./run-bounded.js";

export interface StudioPrFactsEntry { folder: string; branch: string | null; pr: StudioPrFact | null }
export interface StudioPrFacts { lookup(folders: readonly string[]): Promise<StudioPrFactsEntry[]> }

const TTL_MS = 60_000;
const MAX_ENTRIES = 256;
const GIT_TIMEOUT_MS = 5_000;
const GH_TIMEOUT_MS = 15_000;
const GH_BYTES = 64 * 1024;
/** gh calls in flight at once per gateway; the rest wait. */
const GH_CONCURRENCY = 4;
const STATES = { OPEN: "open", MERGED: "merged", CLOSED: "closed" } as const;

const NONE = (folder: string): StudioPrFactsEntry => ({ folder, branch: null, pr: null });

function insideHome(realHome: string, real: string): boolean {
  const inside = relative(realHome, real);
  return !(inside.startsWith(`..${sep}`) || inside === ".." || isAbsolute(inside));
}

/** gh's newest PR for the branch: an open one first, otherwise the most recent (gh lists newest first). */
function pickPullRequest(stdout: string): StudioPrFact | null {
  let rows: unknown;
  try { rows = JSON.parse(stdout); }
  catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (!Array.isArray(rows)) return null;
  const parsed = rows.slice(0, 5).map((row) => {
    const value = row as { number?: unknown; title?: unknown; url?: unknown; state?: unknown };
    const state = typeof value.state === "string" ? STATES[value.state as keyof typeof STATES] : undefined;
    const result = StudioPrFactSchema.safeParse({
      state, number: value.number, url: value.url, title: typeof value.title === "string" ? value.title.slice(0, 300) : value.title,
    });
    return result.success ? result.data : null;
  }).filter((entry): entry is StudioPrFact => entry !== null);
  return parsed.find((entry) => entry.state === "open") ?? parsed[0] ?? null;
}

/**
 * The Review shelf's `pr` fact (t14m): for each folder, its branch and that branch's PR, read with the computer's
 * own git and gh under the owner's environment (no Matrix GitHub token). Only folders inside the Matrix home and
 * inside a repo other than the home repo answer; everything else, and every failure, reads as null. PRs are cached
 * per repo and branch for a minute (failures too, so a signed-out gh is not asked on every poll), bounded.
 */
export function createStudioPrFacts(options: {
  homePath: string;
  gitCommand?: string;
  ghCommand?: string;
  now?: () => number;
  ttlMs?: number;
  maxEntries?: number;
}): StudioPrFacts {
  const homePath = resolve(options.homePath);
  const env: NodeJS.ProcessEnv = { ...githubOwnerEnvironment(homePath), GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", GH_PROMPT_DISABLED: "1" };
  const gitCommand = options.gitCommand ?? "git";
  const ghCommand = options.ghCommand ?? "gh";
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? TTL_MS;
  const maxEntries = Math.max(1, options.maxEntries ?? MAX_ENTRIES);
  const cache = new Map<string, { at: number; pr: StudioPrFact | null }>();
  const inFlight = new Map<string, Promise<StudioPrFact | null>>();
  let running = 0;
  const waiting: Array<() => void> = [];

  async function slot<T>(work: () => Promise<T>): Promise<T> {
    if (running >= GH_CONCURRENCY) await new Promise<void>((wake) => waiting.push(wake));
    running += 1;
    try { return await work(); }
    finally {
      running -= 1;
      waiting.shift()?.();
    }
  }

  async function git(cwd: string, args: readonly string[]): Promise<string | null> {
    const result = await runBounded(gitCommand, args, cwd, env, { timeoutMs: GIT_TIMEOUT_MS }).catch((error: unknown) => {
      console.warn("[studio-pr-facts] git did not run", error instanceof Error ? error.name : typeof error);
      return null;
    });
    return result && result.code === 0 ? result.stdout.trim() : null;
  }

  /** The repo top and branch for a folder, or null when the folder may not answer. */
  async function branchOf(folder: string, realHome: string): Promise<{ top: string; branch: string } | null> {
    const real = await realpath(folder).catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "EACCES") console.warn("[studio-pr-facts] folder unreadable", code ?? typeof error);
      return null;
    });
    if (!real) return null;
    if (!insideHome(realHome, real)) return null;
    const topText = await git(real, ["rev-parse", "--show-toplevel"]);
    if (!topText) return null;
    const top = await realpath(topText).catch((error: unknown) => {
      console.warn("[studio-pr-facts] work tree unreadable", (error as NodeJS.ErrnoException).code ?? typeof error);
      return null;
    });
    // The Matrix home is itself a repo, and a home may sit inside another repo: neither is ever an item's PR.
    if (!top || top === realHome || !insideHome(realHome, top)) return null;
    const branch = await git(real, ["symbolic-ref", "-q", "--short", "HEAD"]);
    if (!branch || branch.length > 255) return null;
    return { top, branch };
  }

  async function askGh(top: string, branch: string): Promise<StudioPrFact | null> {
    const result = await slot(() => runBounded(ghCommand, ["pr", "list", `--head=${branch}`, "--state", "all", "--limit", "5", "--json", "number,title,url,state"], top, env, {
      timeoutMs: GH_TIMEOUT_MS, maxBytes: GH_BYTES,
    })).catch((error: unknown) => {
      console.warn("[studio-pr-facts] gh did not run", error instanceof Error ? error.name : typeof error);
      return null;
    });
    if (!result || result.code !== 0 || result.truncated) {
      if (result) console.warn("[studio-pr-facts] gh pr list failed", result.code);
      return null;
    }
    return pickPullRequest(result.stdout);
  }

  function pullRequestFor(top: string, branch: string): Promise<StudioPrFact | null> {
    const key = `${top}\n${branch}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return Promise.resolve(hit.pr);
    const pending = inFlight.get(key);
    if (pending) return pending;
    const request = askGh(top, branch).then((pr) => {
      cache.delete(key);
      cache.set(key, { at: now(), pr });
      while (cache.size > maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      return pr;
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, request);
    return request;
  }

  return {
    async lookup(folders) {
      const realHome = await realpath(homePath);
      return Promise.all(folders.map(async (folder) => {
        // Items carry home-relative folders; absolute project folders still pass the inside-the-home check below.
        const target = folder.startsWith("/") ? folder : resolveWithinHome(homePath, folder);
        const found = target ? await branchOf(target, realHome) : null;
        if (!found) return NONE(folder);
        return { folder, branch: found.branch, pr: await pullRequestFor(found.top, found.branch) };
      }));
    },
  };
}
