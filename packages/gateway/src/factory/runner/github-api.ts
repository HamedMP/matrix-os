/**
 * GitHub access for a runner (spec 2730 "Credentials", "Platform pieces" 2):
 * one-repo, one-purpose installation tokens minted by the platform
 * (`POST /internal/factory/github-token`), or in local test mode the developer's
 * `MATRIX_FACTORY_DEV_GITHUB_TOKEN`. Tokens live in a small in-memory cache
 * (≤ 64, dropped 5 minutes before expiry) and never touch disk.
 *
 * The REST calls the runner needs (find or open the PR, post a comment) all
 * use `AbortSignal.timeout(10_000)` and fail with `github_unavailable`; GitHub's
 * own messages never reach clients.
 */
import { z } from "zod/v4";
import {
  FACTORY_LIMITS, FACTORY_RUNTIME_HEADERS, FactoryError, FactoryGithubTokenResponseSchema, GithubRepoSchema,
  PLATFORM_FACTORY_PATHS, type FactoryGithubTokenPurpose,
} from "@matrix-os/contracts/factory";

export interface FactoryGithubToken {
  token: string;
  expiresAt: number;
  botLogin: string;
}

export interface FactoryGithubTokens {
  get(repo: string, purpose: FactoryGithubTokenPurpose): Promise<FactoryGithubToken>;
  clear(): void;
}

export type FactoryGithubTokenSource =
  | { kind: "platform"; platformUrl: string; runtimeToken: string; machineId: string; slot: string }
  /** Local test mode: a fixed token, or a getter that reads the owner's saved token each time one is minted. */
  | { kind: "dev"; token: string | (() => string | null) };

const EXPIRY_MARGIN_MS = 5 * 60_000;
const DEV_TOKEN_TTL_MS = 60 * 60_000;

export function createFactoryGithubTokens(options: {
  source: FactoryGithubTokenSource;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (message: string) => void;
}): FactoryGithubTokens {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string) => console.warn(`[factory-github] ${message}`));
  const cache = new Map<string, FactoryGithubToken>();

  function remember(key: string, value: FactoryGithubToken): FactoryGithubToken {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > FACTORY_LIMITS.tokenCache) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return value;
  }

  async function mint(repo: string, purpose: FactoryGithubTokenPurpose): Promise<FactoryGithubToken> {
    const source = options.source;
    if (source.kind === "dev") {
      const token = typeof source.token === "function" ? source.token() : source.token;
      if (!token) {
        log("no development GitHub token is set");
        throw new FactoryError("github_unavailable", 503);
      }
      return { token, expiresAt: now() + DEV_TOKEN_TTL_MS, botLogin: "dev" };
    }
    let response: Response;
    try {
      response = await fetchImpl(new URL(PLATFORM_FACTORY_PATHS.githubToken, source.platformUrl).toString(), {
        method: "POST",
        headers: {
          authorization: `Bearer ${source.runtimeToken}`,
          [FACTORY_RUNTIME_HEADERS.machineId]: source.machineId,
          [FACTORY_RUNTIME_HEADERS.runtimeSlot]: source.slot,
          "content-type": "application/json",
        },
        body: JSON.stringify({ repo, purpose }),
        redirect: "error",
        signal: AbortSignal.timeout(FACTORY_LIMITS.providerApiTimeoutMs),
      });
    } catch (error: unknown) {
      log(`token request failed: ${error instanceof Error ? error.name : "unknown"}`);
      throw new FactoryError("github_unavailable", 503);
    }
    if (!response.ok) {
      log(`token request returned ${response.status}`);
      await response.body?.cancel().catch((error: unknown) => { log(`token body cancel failed: ${error instanceof Error ? error.name : "unknown"}`); });
      throw new FactoryError("github_unavailable", 503);
    }
    const parsed = FactoryGithubTokenResponseSchema.safeParse(await response.json().catch((error: unknown) => {
      log(`token response unreadable: ${error instanceof Error ? error.name : "unknown"}`);
      return null;
    }));
    if (!parsed.success) throw new FactoryError("github_unavailable", 503);
    return { token: parsed.data.token, expiresAt: Date.parse(parsed.data.expiresAt), botLogin: parsed.data.botLogin };
  }

  return {
    async get(repo, purpose) {
      GithubRepoSchema.parse(repo);
      const key = `${repo}:${purpose}`;
      const cached = cache.get(key);
      if (cached && cached.expiresAt - EXPIRY_MARGIN_MS > now()) return cached;
      cache.delete(key);
      return remember(key, await mint(repo, purpose));
    },
    clear: () => cache.clear(),
  };
}

const PullSchema = z.object({ number: z.number().int().positive(), html_url: z.string().url().max(500) }).loose();
const CommentSchema = z.object({ id: z.number().int().positive() }).loose();

export interface FactoryPullRequest { number: number; url: string }

export interface FactoryGithubApi {
  findOpenPull(repo: string, branch: string, token: string): Promise<FactoryPullRequest | null>;
  openPull(repo: string, input: { title: string; body: string; head: string; base: string }, token: string): Promise<FactoryPullRequest>;
  comment(repo: string, number: number, body: string, token: string): Promise<void>;
}

export function createFactoryGithubApi(options: { fetchImpl?: typeof fetch; apiBase?: string; log?: (message: string) => void } = {}): FactoryGithubApi {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBase = (options.apiBase ?? "https://api.github.com").replace(/\/+$/, "");
  const log = options.log ?? ((message: string) => console.warn(`[factory-github] ${message}`));

  async function call(method: string, path: string, token: string, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`${apiBase}${path}`, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "x-github-api-version": "2022-11-28",
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(FACTORY_LIMITS.providerApiTimeoutMs),
      });
    } catch (error: unknown) {
      log(`${method} ${path.split("?")[0]} failed: ${error instanceof Error ? error.name : "unknown"}`);
      throw new FactoryError("github_unavailable", 503);
    }
    if (!response.ok) {
      log(`${method} ${path.split("?")[0]} returned ${response.status}`);
      await response.body?.cancel().catch((error: unknown) => { log(`body cancel failed: ${error instanceof Error ? error.name : "unknown"}`); });
      throw new FactoryError("github_unavailable", 503);
    }
    return response.json().catch((error: unknown) => {
      log(`${method} response unreadable: ${error instanceof Error ? error.name : "unknown"}`);
      throw new FactoryError("github_unavailable", 503);
    });
  }

  const repoPath = (repo: string) => {
    const [owner, name] = GithubRepoSchema.parse(repo).split("/");
    return `/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(name!)}`;
  };

  return {
    async findOpenPull(repo, branch, token) {
      const owner = repo.split("/")[0]!;
      const value = await call("GET", `${repoPath(repo)}/pulls?state=open&per_page=5&head=${encodeURIComponent(`${owner}:${branch}`)}`, token);
      const list = z.array(PullSchema).max(100).safeParse(value);
      if (!list.success) throw new FactoryError("github_unavailable", 503);
      const first = list.data[0];
      return first ? { number: first.number, url: first.html_url } : null;
    },
    async openPull(repo, input, token) {
      const parsed = PullSchema.safeParse(await call("POST", `${repoPath(repo)}/pulls`, token, input));
      if (!parsed.success) throw new FactoryError("github_unavailable", 503);
      return { number: parsed.data.number, url: parsed.data.html_url };
    },
    async comment(repo, number, body, token) {
      const parsed = CommentSchema.safeParse(await call("POST", `${repoPath(repo)}/issues/${Math.trunc(number)}/comments`, token, { body: body.slice(0, 60_000) }));
      if (!parsed.success) throw new FactoryError("github_unavailable", 503);
    },
  };
}
