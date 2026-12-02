/**
 * Connecting GitHub repos to an owner's factory (Control Tower "Connect GitHub
 * repo"). Clerk session or Electron Desktop device bearer of a
 * factory-enabled owner only (the `software-factory` flag), never a runtime
 * token. Mutations also need the app origin (or a bearer without cookies).
 *
 * - `GET  /api/auth/factory/github/installations`: allowlisted installations of
 *   the Matrix Factory app and the first page of each one's repos.
 * - `GET  /api/auth/factory/github/repos`: the owner's links.
 * - `POST /api/auth/factory/github/repos { repo }`: link a repo. The platform asks
 *   GitHub which installation reaches it and accepts only an installation on an
 *   allowlisted account, so a person cannot point the factory at an
 *   installation they merely name.
 * - `DELETE /api/auth/factory/github/repos/:owner/:name`: unlink, then revoke
 *   the tokens the platform issued for the repo.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  FACTORY_LIMITS, GithubRepoSchema, LinkFactoryGithubRepoRequestSchema, PLATFORM_FACTORY_PATHS, factoryErrorBody,
  type FactoryErrorCode, type FactoryGithubInstallation,
} from "@matrix-os/contracts/factory";
import type { FactoryAccess } from "./access.js";
import type { FactoryGithubApp } from "./github-app.js";
import type { FactoryGithubRepoLinkStore } from "./github-repo-links.js";
import { FactoryGithubUnavailableError } from "./github-token.js";
import { looksLikeRuntimeCredential, type FactoryOwnerAuthenticator } from "./provisioning.js";

export interface FactoryGithubRepoRouteDeps {
  authenticate: FactoryOwnerAuthenticator;
  access: FactoryAccess;
  github: FactoryGithubApp;
  links: FactoryGithubRepoLinkStore;
  /** Revokes the repo's issued tokens after an unlink, so computers holding one lose access. Never throws. */
  revokeRepoTokens?: (repo: string) => Promise<void>;
  /** The app origin (`https://app.matrix-os.com`) that cookie-authenticated mutations must come from. */
  appOrigin: string;
  now?: () => Date;
  log?: (message: string) => void;
}

type Status = 400 | 401 | 403 | 404 | 409 | 413 | 500 | 502;

export function createFactoryGithubRepoRoutes(deps: FactoryGithubRepoRouteDeps): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((message: string) => console.warn(`[platform-factory-github] ${message}`));
  const small = bodyLimit({ maxSize: FACTORY_LIMITS.defaultBodyLimitBytes, onError: (c) => fail(c, "payload_too_large", 413) });

  function fail(c: Context, code: FactoryErrorCode, status: Status) {
    c.header("Cache-Control", "no-store");
    return c.json(factoryErrorBody(code), status);
  }

  function sameOrigin(c: Context): boolean {
    const origin = c.req.header("origin");
    if (origin !== undefined) return origin === deps.appOrigin;
    return /^Bearer \S+$/.test(c.req.header("authorization") ?? "") && !c.req.header("cookie");
  }

  /** The signed-in, factory-enabled owner, or the refusal to send. */
  async function owner(c: Context): Promise<{ ownerId: string } | { refusal: Response }> {
    c.header("Cache-Control", "no-store");
    if (looksLikeRuntimeCredential(c)) return { refusal: fail(c, "forbidden", 401) };
    const identity = await deps.authenticate(c);
    if (!identity) return { refusal: fail(c, "forbidden", 401) };
    if (!(await deps.access.allowed(identity.clerkUserId))) return { refusal: fail(c, "factory_not_enabled", 403) };
    return { ownerId: identity.clerkUserId };
  }

  function githubFailure(c: Context, error: unknown) {
    if (!(error instanceof FactoryGithubUnavailableError)) throw error;
    return fail(c, "github_unavailable", 502);
  }

  app.onError((error, c) => {
    log(`repo link request failed: ${error.name}`);
    return fail(c, "internal_error", 500);
  });

  app.get(PLATFORM_FACTORY_PATHS.githubInstallations, async (c) => {
    const who = await owner(c);
    if ("refusal" in who) return who.refusal;
    try {
      const [installations, linked] = await Promise.all([deps.github.listInstallations(), deps.links.list(who.ownerId)]);
      const linkedRepos = new Set(linked.map((link) => link.repo.toLowerCase()));
      const listed: FactoryGithubInstallation[] = await Promise.all(installations.map(async (installation) => {
        const { repos, truncated } = await deps.github.installationRepositories(installation.installationId);
        return {
          ...installation, truncated,
          repositories: repos.map((repo) => ({ ...repo, linked: linkedRepos.has(repo.repo.toLowerCase()) })),
        };
      }));
      return c.json({ installations: listed }, 200);
    } catch (error: unknown) {
      return githubFailure(c, error);
    }
  });

  app.get(PLATFORM_FACTORY_PATHS.githubRepos, async (c) => {
    const who = await owner(c);
    if ("refusal" in who) return who.refusal;
    return c.json({ repos: await deps.links.list(who.ownerId) }, 200);
  });

  app.post(PLATFORM_FACTORY_PATHS.githubRepos, small, async (c) => {
    if (!sameOrigin(c)) return fail(c, "forbidden", 403);
    const who = await owner(c);
    if ("refusal" in who) return who.refusal;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      return fail(c, "invalid_request", 400);
    }
    const parsed = LinkFactoryGithubRepoRequestSchema.safeParse(raw);
    if (!parsed.success) return fail(c, "invalid_request", 400);
    let installation;
    try {
      installation = await deps.github.repoInstallation(parsed.data.repo);
    } catch (error: unknown) {
      return githubFailure(c, error);
    }
    // Not installed there, or installed on an account the operator has not allowed: the same answer.
    if (!installation || !deps.github.allowsAccount(installation.account)) {
      return fail(c, "github_repo_unavailable", 404);
    }
    const outcome = await deps.links.link({
      ownerClerkUserId: who.ownerId, repo: parsed.data.repo, installationId: installation.installationId, createdBy: who.ownerId, now: now(),
    });
    if (outcome.kind === "refused") return fail(c, "forbidden", 403);
    if (outcome.kind === "taken") return fail(c, "github_repo_taken", 409);
    if (outcome.kind === "limit") return fail(c, "factory_repo_limit", 409);
    return c.json({ link: outcome.link, duplicate: outcome.duplicate }, outcome.duplicate ? 200 : 201);
  });

  app.delete(PLATFORM_FACTORY_PATHS.githubRepo, small, async (c) => {
    if (!sameOrigin(c)) return fail(c, "forbidden", 403);
    const repo = GithubRepoSchema.safeParse(`${c.req.param("owner")}/${c.req.param("name")}`);
    if (!repo.success) return fail(c, "invalid_request", 400);
    const who = await owner(c);
    if ("refusal" in who) return who.refusal;
    const removed = await deps.links.unlink(who.ownerId, repo.data);
    if (removed) await deps.revokeRepoTokens?.(repo.data);
    return c.json({ removed }, 200);
  });

  return app;
}
