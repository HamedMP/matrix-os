/**
 * Repository permission of a PR comment author (spec 2730 "Who can do what"):
 * the Matrix Factory app's installation token asks GitHub for the author's
 * collaborator permission, so the owner's main computer can treat people who
 * can write to the repo as members of that factory's project. Bots (and the
 * factory app itself) never count. Answers are cached briefly (5 min, ≤ 256);
 * failures are not cached and resolve to null, which the coordinator treats as
 * a non-member.
 */
import { FACTORY_LIMITS } from "@matrix-os/contracts/factory";
import type { FactoryGithubSource } from "./config.js";
import { readCappedText } from "./read-capped.js";
import type { FactoryGithubTokenMinter } from "./github-token.js";

const API = "https://api.github.com";
const MAX_RESPONSE_BYTES = 16 * 1024;
export const GITHUB_PERMISSION_CACHE_TTL_MS = 5 * 60 * 1000;
export const GITHUB_PERMISSION_CACHE_MAX = 256;
/** A human GitHub login; `[bot]` accounts never match. */
const HUMAN_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

export type GithubRepoPermission = "admin" | "maintain" | "write" | "triage" | "read" | "none";
const PERMISSIONS: readonly GithubRepoPermission[] = ["admin", "maintain", "write", "triage", "read", "none"];
const WRITERS: ReadonlySet<GithubRepoPermission> = new Set(["admin", "maintain", "write"]);

export const isRepoWriter = (permission: GithubRepoPermission | null): boolean => permission !== null && WRITERS.has(permission);

export interface GithubPermissionResolver {
  /** The author's permission on the source repo, or null when it could not be learned (or the author is a bot). */
  permission(source: FactoryGithubSource, author: { login: string; type?: string | null }): Promise<GithubRepoPermission | null>;
  clear(): void;
}

export function createGithubPermissionResolver(options: {
  minter: Pick<FactoryGithubTokenMinter, "mint">;
  /** The app's bot login: fixed, or read as known right now (from the app slug). */
  botLogin: string | (() => string);
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (message: string) => void;
}): GithubPermissionResolver {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string) => console.warn(`[platform-factory-github] ${message}`));
  const botLogin = typeof options.botLogin === "string" ? () => options.botLogin as string : options.botLogin;
  const cache = new Map<string, { permission: GithubRepoPermission; expiresAt: number }>();

  async function lookup(source: FactoryGithubSource, login: string): Promise<GithubRepoPermission | null> {
    const { token } = await options.minter.mint(source, "read");
    let response: Response;
    try {
      response = await fetchImpl(`${API}/repos/${source.repo}/collaborators/${encodeURIComponent(login)}/permission`, {
        headers: {
          accept: "application/vnd.github+json", authorization: `Bearer ${token}`,
          "x-github-api-version": "2022-11-28", "user-agent": "matrix-os-factory",
        },
        redirect: "error",
        signal: AbortSignal.timeout(FACTORY_LIMITS.providerApiTimeoutMs),
      });
    } catch (error: unknown) {
      log(`permission lookup failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      return null;
    }
    // Not a collaborator (or an unknown login): no access, a definite answer.
    if (response.status === 404) {
      await response.body?.cancel();
      return "none";
    }
    const text = response.ok ? await readCappedText(response, MAX_RESPONSE_BYTES) : null;
    if (text === null) {
      if (!response.ok) await response.body?.cancel();
      log(`permission lookup answered ${response.status}`);
      return null;
    }
    let body: { permission?: unknown; role_name?: unknown };
    try {
      body = JSON.parse(text) as typeof body;
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      log("permission lookup response unreadable");
      return null;
    }
    // `role_name` distinguishes maintain and triage, which `permission` folds into write and read.
    for (const candidate of [body.role_name, body.permission]) {
      if (typeof candidate === "string" && (PERMISSIONS as readonly string[]).includes(candidate)) return candidate as GithubRepoPermission;
    }
    return null;
  }

  return {
    async permission(source, author) {
      const login = author.login;
      if (author.type === "Bot" || login.toLowerCase() === botLogin().toLowerCase() || !HUMAN_LOGIN.test(login)) return null;
      const key = `${source.repo.toLowerCase()}:${login.toLowerCase()}`;
      const cached = cache.get(key);
      cache.delete(key);
      if (cached && cached.expiresAt > now()) {
        cache.set(key, cached);
        return cached.permission;
      }
      let permission: GithubRepoPermission | null;
      try {
        permission = await lookup(source, login);
      } catch (error: unknown) {
        log(`permission lookup failed: ${error instanceof Error ? error.name : "UnknownError"}`);
        return null;
      }
      if (permission === null) return null;
      cache.set(key, { permission, expiresAt: now() + GITHUB_PERMISSION_CACHE_TTL_MS });
      while (cache.size > GITHUB_PERMISSION_CACHE_MAX) cache.delete(cache.keys().next().value!);
      return permission;
    },
    clear() {
      cache.clear();
    },
  };
}
