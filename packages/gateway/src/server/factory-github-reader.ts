/**
 * The coordinator's GitHub read port (spec 2730 "Stage engine" ship gate and
 * outcome): pull request state, combined checks on the head commit, and the
 * PR's commits, read with a one-repo `read` token (platform-minted, or the
 * development token in local test mode). Every call has a 10 s deadline;
 * failures are logged by name and surface as `github_unavailable`.
 */
import { z } from "zod/v4";
import { FACTORY_LIMITS, FactoryError, GithubRepoSchema } from "@matrix-os/contracts/factory";
import type { FactoryGithubReader, FactoryPullRequestCommit, FactoryPullRequestState } from "../factory/coordinator/types.js";
import type { FactoryGithubTokens } from "../factory/runner/github-api.js";

const PullSchema = z.object({ state: z.enum(["open", "closed"]), draft: z.boolean().optional(), merged_at: z.string().max(64).nullable().optional(),
  head: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) }).loose() }).loose();
const Total = z.number().int().nonnegative().optional();
const CheckRunsSchema = z.object({ total_count: Total, check_runs: z.array(z.object({
  name: z.string().max(200), status: z.string().max(40), conclusion: z.string().max(40).nullable().optional() }).loose()).max(500) }).loose();
const StatusSchema = z.object({ total_count: Total, statuses: z.array(z.object({ context: z.string().max(200), state: z.string().max(40) }).loose()).max(500) }).loose();
const CommitsSchema = z.array(z.object({ author: z.object({ login: z.string().max(100) }).loose().nullable().optional(),
  commit: z.object({ committer: z.object({ date: z.string().max(64) }).loose().nullable().optional() }).loose() }).loose()).max(100);
const UserSchema = z.object({ login: z.string().min(1).max(100) }).loose();

const FAILED = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure", "stale"]);
const SUMMARY_BYTES = 8 * 1024, MAX_CHECK_PAGES = 5, MAX_LOGINS = 8; // 100 checks per page; past 5 pages the read is incomplete, never `success`.

export interface FactoryGithubReaderOptions {
  tokens: FactoryGithubTokens;
  /** Logins that count as the factory (first MAX_LOGINS kept). Token logins learned later sit in an LRU of MAX_LOGINS, oldest evicted. */
  appLogins?: readonly string[];
  /** Local test mode: the development token's own login counts as the factory. */
  resolveTokenLogin?: boolean;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
}

export function createFactoryGithubReader(options: FactoryGithubReaderOptions): FactoryGithubReader {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBase = (options.apiBase ?? "https://api.github.com").replace(/\/+$/, "");
  const log = options.log ?? ((message: string) => console.warn(`[factory-github-reader] ${message}`));
  const configured = new Set((options.appLogins ?? []).slice(0, MAX_LOGINS).map((login) => login.toLowerCase())), learned = new Set<string>();
  const learn = (login: string) => { const key = login.toLowerCase(); learned.delete(key); learned.add(key); if (learned.size > MAX_LOGINS) learned.delete(learned.values().next().value as string); };
  // Local test mode: the login of the current development token; re-read when the owner saves a new token.
  let resolvedToken: string | null = null, tokenLogin: string | null = null;

  async function get(repo: string, path: string): Promise<unknown> {
    GithubRepoSchema.parse(repo);
    const token = await options.tokens.get(repo, "read");
    if (token.botLogin && token.botLogin !== "dev") learn(token.botLogin);
    if (options.resolveTokenLogin && token.token !== resolvedToken) {
      resolvedToken = token.token;
      const user = UserSchema.safeParse(await call(token.token, "/user"));
      tokenLogin = user.success ? user.data.login.toLowerCase() : null;
    }
    return call(token.token, `/repos/${repo}${path}`);
  }

  async function call(token: string, path: string): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`${apiBase}${path}`, {
        headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28" },
        redirect: "error",
        signal: AbortSignal.timeout(FACTORY_LIMITS.providerApiTimeoutMs),
      });
    } catch (error: unknown) {
      log(`request failed: ${error instanceof Error ? error.name : "unknown"}`);
      throw new FactoryError("github_unavailable", 503);
    }
    if (response.status === 404) {
      await response.body?.cancel().catch((error: unknown) => log(`body cancel failed: ${error instanceof Error ? error.name : "unknown"}`));
      return null;
    }
    if (!response.ok) {
      log(`request returned ${response.status}`);
      await response.body?.cancel().catch((error: unknown) => log(`body cancel failed: ${error instanceof Error ? error.name : "unknown"}`));
      throw new FactoryError("github_unavailable", 503);
    }
    return response.json().catch((error: unknown) => {
      log(`response unreadable: ${error instanceof Error ? error.name : "unknown"}`);
      throw new FactoryError("github_unavailable", 503);
    });
  }

  /** Every page of a head commit's checks; `complete` is false when GitHub reports more than was read or a page is unreadable (a 404 on page 1 means none). */
  async function readPages<T extends { total_count?: number }, I>(repo: string, path: string, schema: z.ZodType<T>, items: (page: T) => I[]) {
    const all: I[] = [];
    for (let page = 1; page <= MAX_CHECK_PAGES; page += 1) {
      const raw = await get(repo, `${path}?per_page=100&page=${page}`), parsed = schema.safeParse(raw);
      if (!parsed.success) return { items: all, complete: page === 1 && raw === null };
      const batch = items(parsed.data); all.push(...batch);
      if (all.length >= (parsed.data.total_count ?? 0) || batch.length === 0) return { items: all, complete: all.length >= (parsed.data.total_count ?? 0) };
    }
    return { items: all, complete: false };
  }

  return {
    get appLogins() { return [...new Set([...configured, ...learned, ...(tokenLogin ? [tokenLogin] : [])])]; },
    async pullRequest(repo, prNumber): Promise<FactoryPullRequestState | null> {
      const raw = await get(repo, `/pulls/${prNumber}`);
      if (raw === null) return null;
      const pull = PullSchema.safeParse(raw);
      if (!pull.success) throw new FactoryError("github_unavailable", 503);
      // CI reports through check runs or commit statuses; both gate the ship.
      const head = `/commits/${pull.data.head.sha}`;
      const [runs, statuses] = await Promise.all([readPages(repo, `${head}/check-runs`, CheckRunsSchema, (page) => page.check_runs), readPages(repo, `${head}/status`, StatusSchema, (page) => page.statuses)]);
      const list = [
        ...runs.items.map((run) => ({ name: run.name, failed: FAILED.has(run.conclusion ?? ""), done: run.status === "completed" })),
        ...statuses.items.map((s) => ({ name: s.context, failed: s.state === "failure" || s.state === "error", done: s.state !== "pending" })),
      ];
      const failing = list.filter((entry) => entry.failed).map((entry) => entry.name);
      const checks: FactoryPullRequestState["checks"] = failing.length > 0 ? "failure"
        : !runs.complete || !statuses.complete || list.some((entry) => !entry.done) ? "pending"
        : list.length === 0 ? "none" : "success";
      const state: FactoryPullRequestState["state"] = pull.data.merged_at ? "merged"
        : pull.data.state === "closed" ? "closed" : pull.data.draft ? "draft" : "open";
      return {
        state, mergedAt: pull.data.merged_at ?? null, checks,
        ...(failing.length ? { checksSummary: Buffer.from(`Failing checks: ${failing.join(", ")}`).subarray(0, SUMMARY_BYTES).toString("utf8") } : {}),
      };
    },
    async commits(repo, prNumber): Promise<FactoryPullRequestCommit[]> {
      const all: FactoryPullRequestCommit[] = []; // GitHub lists at most 250 commits, 100 per page; an unreadable page must not record `merged_clean`.
      for (let page = 1, size = 100; size === 100 && page <= 3; page += 1) {
        const parsed = CommitsSchema.safeParse(await get(repo, `/pulls/${prNumber}/commits?per_page=100&page=${page}`));
        if (!parsed.success) throw new FactoryError("github_unavailable", 503);
        size = parsed.data.length; all.push(...parsed.data.map((entry) => ({ authorLogin: entry.author?.login ?? null, committedAt: entry.commit.committer?.date ?? new Date(0).toISOString() })));
      }
      return all;
    },
  };
}
