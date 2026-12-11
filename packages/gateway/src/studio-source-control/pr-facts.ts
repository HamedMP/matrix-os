import { realpath } from "node:fs/promises";
import { basename, dirname, relative, resolve, sep, isAbsolute } from "node:path";
import { StudioPrCheckoutSchema, StudioPrFactSchema, type StudioPrCheckout, type StudioPrFact } from "@matrix-os/contracts/studio";
import { githubOwnerEnvironment } from "../github-owner-environment.js";
import { validateGitHubUrl } from "../github-project-clone.js";
import { resolveWithinHome } from "../path-security.js";
import { SourceControlError } from "./errors.js";
import { withPreviewRepository } from "./preview-repository.js";
import { runBounded } from "./run-bounded.js";

export interface StudioPrFactsEntry { folder: string; branch: string | null; pr: StudioPrFact | null; checkout?: StudioPrCheckout }
export interface StudioPrFacts { lookup(folders: readonly string[]): Promise<StudioPrFactsEntry[]> }

const TTL_MS = 60_000;
const MAX_ENTRIES = 256;
const GIT_TIMEOUT_MS = 5_000;
const GH_TIMEOUT_MS = 15_000;
const GH_BYTES = 64 * 1024;
/** gh calls in flight at once per gateway; the rest wait. */
const GH_CONCURRENCY = 4;
const STATES = { OPEN: "open", MERGED: "merged", CLOSED: "closed" } as const;
type PrHead = { repository: string; branch: string; head: string };

const NONE = (folder: string): StudioPrFactsEntry => ({ folder, branch: null, pr: null });

function insideHome(realHome: string, real: string): boolean {
  const inside = relative(realHome, real);
  return !(inside.startsWith(`..${sep}`) || inside === ".." || isAbsolute(inside));
}

/** Prefer the newest open PR whose source exactly matches the local checkout. */
function pickPullRequest(stdout: string, expected: PrHead): StudioPrFact | null {
  let rows: unknown;
  try { rows = JSON.parse(stdout); }
  catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (!Array.isArray(rows)) return null;
  const parsed = rows.slice(0, 5).map((row) => {
    if (!row || typeof row !== "object") return null;
    const value = row as {
      number?: unknown; title?: unknown; url?: unknown; state?: unknown;
      headRefName?: unknown; headRefOid?: unknown;
      headRepository?: { name?: unknown } | null; headRepositoryOwner?: { login?: unknown } | null;
    };
    const owner = value.headRepositoryOwner?.login;
    const repo = value.headRepository?.name;
    const matches = value.headRefName === expected.branch && value.headRefOid === expected.head
      && typeof owner === "string" && typeof repo === "string"
      && `${owner}/${repo}`.toLowerCase() === expected.repository.toLowerCase();
    if (!matches) return null;
    const state = typeof value.state === "string" ? STATES[value.state as keyof typeof STATES] : undefined;
    const result = StudioPrFactSchema.safeParse({
      state, number: value.number, url: value.url, title: typeof value.title === "string" ? value.title.slice(0, 300) : value.title,
    });
    if (!result.success) return null;
    const url = `https://github.com/${expected.repository}/pull/${result.data.number}`;
    return result.data.url.toLowerCase() === url.toLowerCase() ? result.data : null;
  }).filter((entry): entry is StudioPrFact => entry !== null);
  return parsed.find((entry) => entry.state === "open") ?? parsed[0] ?? null;
}

/**
 * The Review shelf's `pr` fact (t14m): for each folder, its branch and that branch's PR, read with the computer's
 * own git and gh under the owner's environment (no Matrix GitHub token). Only folders inside the Matrix home and
 * inside a repo other than the home repo answer. PRs are scoped to the checkout, origin, branch and head SHA
 * and cached for a minute (failures too, so a signed-out gh is not asked on every poll), bounded.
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
    return result && result.code === 0 && !result.truncated ? result.stdout.trimEnd() : null;
  }

  function realFolder(folder: string): Promise<string | null> {
    return realpath(folder).catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "EACCES") console.warn("[studio-pr-facts] folder unreadable", code ?? typeof error);
      return null;
    });
  }

  async function githubRepository(cwd: string): Promise<string | null> {
    const origin = await git(cwd, ["remote", "get-url", "origin"]);
    if (!origin) return null;
    const parsed = validateGitHubUrl(origin.replace(/^ssh:\/\/git@github\.com\//, "git@github.com:"));
    return parsed.ok ? `${parsed.owner}/${parsed.repo}` : null;
  }

  async function askGh(expected: PrHead): Promise<StudioPrFact | null> {
    const args = [
      "pr", "list", `--head=${expected.branch}`, "--state", "all", "--limit", "5",
      "--repo", `github.com/${expected.repository}`,
      "--json", "number,title,url,state,headRefName,headRefOid,headRepository,headRepositoryOwner",
    ];
    const result = await slot(() => runBounded(ghCommand, args, homePath, env, {
      timeoutMs: GH_TIMEOUT_MS, maxBytes: GH_BYTES,
    })).catch((error: unknown) => {
      console.warn("[studio-pr-facts] gh did not run", error instanceof Error ? error.name : typeof error);
      return null;
    });
    if (!result || result.code !== 0 || result.truncated) {
      if (result) console.warn("[studio-pr-facts] gh pr list failed", result.code);
      return null;
    }
    return pickPullRequest(result.stdout, expected);
  }

  function pullRequestFor(top: string, expected: PrHead): Promise<StudioPrFact | null> {
    const key = JSON.stringify([top, expected.repository, expected.branch, expected.head]);
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return Promise.resolve(hit.pr);
    const pending = inFlight.get(key);
    if (pending) return pending;
    if (inFlight.size >= MAX_ENTRIES) return Promise.resolve(null);
    const request = askGh(expected).then((pr) => {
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

  async function lookupFolder(folder: string, realHome: string): Promise<StudioPrFactsEntry> {
    const target = isAbsolute(folder) ? folder : resolveWithinHome(homePath, folder);
    const real = target ? await realFolder(target) : null;
    if (!target || !real || real === realHome || !insideHome(realHome, real)) return NONE(folder);
    const result = await git(real, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
    const [top, common, ...extra] = result?.split("\n") ?? [];
    if (!top || !common || extra.length || !isAbsolute(top) || !isAbsolute(common) || basename(common) !== ".git") return NONE(folder);
    const root = dirname(common);
    if (top === realHome || root === realHome || !insideHome(realHome, top) || !insideHome(realHome, root) || !insideHome(top, real)) return NONE(folder);

    try {
      return await withPreviewRepository(top, root, async ({ checkout, head, branch }) => {
        if (!head || (branch !== null && (!branch || branch.length > 255))) return NONE(folder);
        const repository = await githubRepository(checkout.path);
        const local = StudioPrCheckoutSchema.safeParse({
          root: relative(realHome, top), repositoryRoot: relative(realHome, root), head, githubRepository: repository,
        });
        if (!local.success) return NONE(folder);
        const pr = branch && repository ? await pullRequestFor(top, { branch, repository, head }) : null;
        if (await realFolder(target) !== real || (repository && await githubRepository(checkout.path) !== repository)) return NONE(folder);
        return { folder, branch, checkout: local.data, pr };
      });
    } catch (error: unknown) {
      if (!(error instanceof SourceControlError)) {
        console.warn("[studio-pr-facts] checkout unreadable", error instanceof Error ? error.name : typeof error);
      }
      return NONE(folder);
    }
  }

  return {
    async lookup(folders) {
      const realHome = await realpath(homePath);
      return Promise.all(folders.map((folder) => lookupFolder(folder, realHome)));
    },
  };
}
