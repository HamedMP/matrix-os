/**
 * `POST /internal/factory/github-token` (spec 2730 "Platform pieces" 2). A
 * computer's runtime token asks for `{ repo, purpose }`; the repo must be
 * linked to that owner (`factory_github_repo_links`). The platform mints an
 * installation token for that one repository with only that purpose's
 * permissions (never `workflows`), at most one hour. Tokens are cached in a
 * bounded map (≤ 64) and reused while they have more than 10 minutes left.
 * Unlinking a repo revokes its cached tokens at GitHub, so tokens computers
 * already hold stop working, and a token minted while an unlink lands is
 * revoked before it is returned; a token evicted from the cache (or minted by
 * another platform instance) lives until its expiry, at most one hour.
 */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  FACTORY_LIMITS, FactoryGithubTokenRequestSchema, PLATFORM_FACTORY_PATHS, factoryErrorBody,
  type FactoryGithubTokenPurpose,
} from "@matrix-os/contracts/factory";
import type { PlatformDB } from "../db.js";
import { createGitHubAppJwt } from "../core-repo/github.js";
import type { FactoryGithubConfig, FactoryGithubSource } from "./config.js";
import type { FactoryGithubRepoLinkStore } from "./github-repo-links.js";
import { readCappedText } from "./read-capped.js";
import { authenticateFactoryRuntime, factoryRuntimeHeaders } from "./runtime-auth.js";

const API = "https://api.github.com";
const MAX_TOKEN_LIFETIME_MS = 60 * 60 * 1000;
const REUSE_MARGIN_MS = 10 * 60 * 1000;
const MAX_RESPONSE_BYTES = 64 * 1024;

type Permission = "read" | "write";
/** The only permissions each purpose gets. No purpose includes `workflows` or `administration`. */
export const FACTORY_GITHUB_PERMISSIONS: Readonly<Record<FactoryGithubTokenPurpose, Readonly<Record<string, Permission>>>> = {
  read: { metadata: "read", contents: "read", pull_requests: "read", checks: "read", statuses: "read", actions: "read" },
  push: { metadata: "read", contents: "write", pull_requests: "write" },
  comment: { metadata: "read", pull_requests: "write", issues: "write" },
};

/** The coordinator reads PRs and posts comments; only employees push. */
export const FACTORY_GITHUB_PURPOSES_BY_ROLE: Readonly<Record<"coordinator" | "employee", readonly FactoryGithubTokenPurpose[]>> = {
  coordinator: ["read", "comment"],
  employee: ["read", "push", "comment"],
};

export class FactoryGithubUnavailableError extends Error {
  constructor() {
    super("GitHub token unavailable");
    this.name = "FactoryGithubUnavailableError";
  }
}

export interface FactoryGithubToken {
  token: string;
  expiresAt: string;
}

export interface FactoryGithubTokenMinter {
  mint(source: FactoryGithubSource, purpose: FactoryGithubTokenPurpose): Promise<FactoryGithubToken>;
  /** Revokes at GitHub and forgets every cached token for one repo. Best effort: never throws. */
  revokeRepo(repo: string): Promise<void>;
  readonly cacheSize: number;
  clear(): void;
}

export function createFactoryGithubTokenMinter(options: {
  config: FactoryGithubConfig;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  maxCache?: number;
}): FactoryGithubTokenMinter {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());
  const maxCache = options.maxCache ?? FACTORY_LIMITS.tokenCache;
  const cache = new Map<string, FactoryGithubToken & { expiresAtMs: number }>();

  async function request(source: FactoryGithubSource, purpose: FactoryGithubTokenPurpose): Promise<FactoryGithubToken & { expiresAtMs: number }> {
    const [, name] = source.repo.split("/");
    let response: Response;
    try {
      response = await fetchImpl(`${API}/app/installations/${source.installationId}/access_tokens`, {
        method: "POST",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${createGitHubAppJwt(options.config.appId, options.config.privateKey, now())}`,
          "content-type": "application/json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "matrix-os-factory",
        },
        body: JSON.stringify({ repositories: [name], permissions: FACTORY_GITHUB_PERMISSIONS[purpose] }),
        redirect: "error",
        signal: AbortSignal.timeout(FACTORY_LIMITS.providerApiTimeoutMs),
      });
    } catch (error: unknown) {
      console.warn("[platform-factory] GitHub token request failed:", error instanceof Error ? error.name : "unknown");
      throw new FactoryGithubUnavailableError();
    }
    const text = response.ok ? await readCappedText(response, MAX_RESPONSE_BYTES) : null;
    if (text === null) {
      if (!response.ok) await response.body?.cancel();
      console.warn("[platform-factory] GitHub token request answered", response.status);
      throw new FactoryGithubUnavailableError();
    }
    let body: { token?: unknown; expires_at?: unknown };
    try {
      body = JSON.parse(text) as typeof body;
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new FactoryGithubUnavailableError();
    }
    if (typeof body.token !== "string" || body.token.length < 8 || body.token.length > 512) throw new FactoryGithubUnavailableError();
    const reported = typeof body.expires_at === "string" ? Date.parse(body.expires_at) : Number.NaN;
    const ceiling = now().getTime() + MAX_TOKEN_LIFETIME_MS;
    const expiresAtMs = Number.isFinite(reported) ? Math.min(reported, ceiling) : ceiling;
    return { token: body.token, expiresAt: new Date(expiresAtMs).toISOString(), expiresAtMs };
  }

  return {
    async mint(source, purpose) {
      const key = `${source.installationId}:${source.repo.toLowerCase()}:${purpose}`;
      const current = now().getTime();
      const cached = cache.get(key);
      if (cached && cached.expiresAtMs - current > REUSE_MARGIN_MS) {
        cache.delete(key);
        cache.set(key, cached);
        return { token: cached.token, expiresAt: cached.expiresAt };
      }
      cache.delete(key);
      const minted = await request(source, purpose);
      for (const [entryKey, entry] of cache) if (entry.expiresAtMs <= current) cache.delete(entryKey);
      cache.set(key, minted);
      while (cache.size > maxCache) cache.delete(cache.keys().next().value!);
      return { token: minted.token, expiresAt: minted.expiresAt };
    },
    async revokeRepo(repo) {
      const repoKey = repo.toLowerCase();
      const held: string[] = [];
      for (const [key, entry] of cache) {
        // Keys are `installationId:owner/name:purpose`.
        if (key.slice(key.indexOf(":") + 1, key.lastIndexOf(":")) !== repoKey) continue;
        cache.delete(key);
        held.push(entry.token);
      }
      await Promise.all(held.map(async (token) => {
        try {
          const response = await fetchImpl(`${API}/installation/token`, {
            method: "DELETE",
            headers: {
              accept: "application/vnd.github+json",
              authorization: `Bearer ${token}`,
              "x-github-api-version": "2022-11-28",
              "user-agent": "matrix-os-factory",
            },
            redirect: "error",
            signal: AbortSignal.timeout(FACTORY_LIMITS.providerApiTimeoutMs),
          });
          await response.body?.cancel();
          // 401: the token already expired or was revoked.
          if (response.status !== 204 && response.status !== 401) {
            console.warn("[platform-factory] GitHub token revocation answered", response.status);
          }
        } catch (error: unknown) {
          console.warn("[platform-factory] GitHub token revocation failed:", error instanceof Error ? error.name : "unknown");
        }
      }));
    },
    get cacheSize() {
      return cache.size;
    },
    clear() {
      cache.clear();
    },
  };
}

export function createFactoryGithubTokenRoutes(deps: {
  db: PlatformDB;
  platformSecret: string;
  sources: Pick<FactoryGithubRepoLinkStore, "findByRepo">;
  /** The app's bot login (from the app slug), returned for outcome attribution. */
  botLogin: () => Promise<string>;
  minter: FactoryGithubTokenMinter;
}): Hono {
  const app = new Hono();
  app.post(
    PLATFORM_FACTORY_PATHS.githubToken,
    bodyLimit({ maxSize: FACTORY_LIMITS.defaultBodyLimitBytes, onError: (c) => c.json(factoryErrorBody("payload_too_large"), 413) }),
    async (c) => {
      c.header("Cache-Control", "no-store");
      const auth = await authenticateFactoryRuntime({ db: deps.db, platformSecret: deps.platformSecret, route: "github-token", ...factoryRuntimeHeaders(c) });
      if (!auth.ok) return c.json(factoryErrorBody(auth.code), auth.status);
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError)) throw error;
        return c.json(factoryErrorBody("invalid_request"), 400);
      }
      const parsed = FactoryGithubTokenRequestSchema.safeParse(raw);
      if (!parsed.success) return c.json(factoryErrorBody("invalid_request"), 400);
      const source = await deps.sources.findByRepo(parsed.data.repo);
      // Unknown repos and other owners' repos answer the same way.
      if (!source || source.ownerClerkUserId !== auth.machine.clerkUserId
        || !FACTORY_GITHUB_PURPOSES_BY_ROLE[auth.role].includes(parsed.data.purpose)) {
        return c.json(factoryErrorBody("forbidden"), 403);
      }
      try {
        const minted = await deps.minter.mint(source, parsed.data.purpose);
        // An unlink can land while GitHub mints: it deletes the link, then sweeps a cache
        // this token was not in yet. Re-check the link and revoke the fresh token if it is gone.
        const still = await deps.sources.findByRepo(parsed.data.repo);
        if (!still || still.ownerClerkUserId !== auth.machine.clerkUserId) {
          await deps.minter.revokeRepo(parsed.data.repo);
          return c.json(factoryErrorBody("forbidden"), 403);
        }
        return c.json({ token: minted.token, expiresAt: minted.expiresAt, botLogin: await deps.botLogin() }, 200);
      } catch (error: unknown) {
        if (!(error instanceof FactoryGithubUnavailableError)) throw error;
        return c.json(factoryErrorBody("github_unavailable"), 502);
      }
    },
  );
  return app;
}
