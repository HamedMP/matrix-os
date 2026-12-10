import { resolve } from "node:path";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod/v4";
import {
  StudioSourceControlCommitRequestSchema,
  StudioSourceControlCommitResponseSchema,
  StudioSourceControlDiffQuerySchema,
  StudioSourceControlDiffSchema,
  StudioSourceControlProjectQuerySchema,
  StudioSourceControlRemoteRequestSchema,
  StudioSourceControlStatusSchema,
  StudioSourceControlPullRequestResponseSchema,
  StudioSourceControlCreatePullRequestResponseSchema,
  StudioPrFactsRequestSchema,
  StudioSourceControlCommitMessageRequestSchema,
  StudioSourceControlCommitMessageResponseSchema,
  StudioSourceControlDraftAgentResponseSchema,
  StudioSourceControlDraftNotReadySchema,
  StudioPrFactsResponseSchema,
  type StudioSourceControlErrorCode,
  type StudioSourceControlProjectRef,
} from "@matrix-os/contracts/studio";
import { createProjectManager, type PullRequestSummary } from "../project-manager.js";
import { ownerScopeFromPrincipal, type RequestPrincipal } from "../request-principal.js";
import { SourceControlError, type StudioSourceControl } from "./git-repo.js";
import type { StudioPrFacts } from "./pr-facts.js";

const BODY_LIMIT_BYTES = 16 * 1024;
/** 64 absolute folders of up to 1 KiB each, plus JSON. */
const PR_FACTS_BODY_LIMIT_BYTES = 80 * 1024;

const STATUS_BY_CODE: Record<StudioSourceControlErrorCode, 400 | 404 | 409 | 413 | 429 | 503> = {
  invalid_request: 400,
  not_a_project: 404,
  not_a_repository: 409,
  nothing_to_commit: 409,
  identity_missing: 409,
  no_remote: 409,
  push_rejected: 409,
  pull_conflict: 409,
  busy: 429,
  unavailable: 503,
  github_unavailable: 409,
  pull_request_exists: 409,
  too_large: 413,
  not_ready: 409,
};

/**
 * WS-5's one-shot commit message drafter (packages/gateway/src/chat/commit-message-draft.ts): the owner's default
 * route, no tools, funded readiness, one in flight per owner. It throws an error whose `code` is one of these.
 */
export interface CommitMessageDrafter {
  draft(input: { owner: { type: "personal"; ownerId: string }; diff: string; projectId?: string; signal: AbortSignal }): Promise<{ subject: string; body: string }>;
  /** The route draft() would use, or null whenever it would answer not_ready. */
  describeDefaultRoute?(input: { owner: { type: "personal"; ownerId: string }; projectId?: string; signal: AbortSignal }): Promise<DraftRouteAnswer>;
}
/** Phase A answers a route or null; phase B adds `ready` and, when not ready, a reason. */
type DraftRouteAnswer =
  | { ready?: true; harness: string; label: string }
  | { ready: false; reason: string; harness?: string | null }
  | null;
const HARNESS_ID = /^[a-z][a-z0-9-]{0,31}$/;

function draftAgentAnswer(route: DraftRouteAnswer) {
  if (!route) return { ready: false, label: null, reason: null, harness: null };
  const harness = typeof route.harness === "string" && HARNESS_ID.test(route.harness) ? route.harness : null;
  if (route.ready === false) {
    const reason = StudioSourceControlDraftNotReadySchema.safeParse(route.reason);
    return { ready: false, label: null, reason: reason.success ? reason.data : "unavailable", harness: reason.success ? harness : null };
  }
  const label = DRAFT_AGENT_LABEL.test(route.label.trim()) ? route.label.trim() : "Matrix";
  return { ready: true, label, reason: null, harness };
}
const DRAFT_AGENT_LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/;
const DRAFT_CODES = new Set<StudioSourceControlErrorCode>(["unavailable", "not_ready", "too_large", "invalid_request"]);

/** The drafter's code when it is one it may send; anything else is logged by name and reads as unavailable. */
function draftFailureCode(error: unknown): StudioSourceControlErrorCode {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && DRAFT_CODES.has(code as StudioSourceControlErrorCode)) return code as StudioSourceControlErrorCode;
  console.warn("[studio-source-control] commit message draft failed", error instanceof Error ? error.name : typeof error);
  return "unavailable";
}

/** What the routes need of a registered project: its repo folder, slug and GitHub repo. */
export interface ResolvedProject {
  dir: string;
  project: { slug: string; id?: string; github?: { owner: string; repo: string; htmlUrl?: string } };
}
export type PullRequestLister = (slug: string, principal: RequestPrincipal) => Promise<PullRequestSummary[]>;

const PR_CACHE_MS = 60_000;
const PR_CACHE_MAX = 64;

/** The project's open PRs through project-manager's `gh pr list`, kept a minute per project (bounded). */
export function createPullRequestLister(options: { homePath: string; now?: () => number }): PullRequestLister {
  const projects = createProjectManager({ homePath: options.homePath });
  const now = options.now ?? Date.now;
  const cache = new Map<string, { at: number; prs: PullRequestSummary[] }>();
  return async (slug, principal) => {
    const hit = cache.get(slug);
    if (hit && now() - hit.at < PR_CACHE_MS) return hit.prs;
    const result = await projects.listPullRequests(slug, ownerScopeFromPrincipal(principal));
    if (!result.ok) throw new SourceControlError("github_unavailable");
    cache.delete(slug);
    cache.set(slug, { at: now(), prs: result.prs.slice(0, 200) });
    while (cache.size > PR_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return result.prs;
  };
}

/** The registered, eligible project named by slug or folder path; never a folder the registry doesn't name. */
export type ProjectResolver = (ref: StudioSourceControlProjectRef, principal: RequestPrincipal) => Promise<ResolvedProject>;

export function createProjectResolver(options: { homePath: string }): ProjectResolver {
  const projects = createProjectManager({ homePath: options.homePath });
  return async (ref, principal) => {
    const ownerScope = ownerScopeFromPrincipal(principal);
    let project: Awaited<ReturnType<typeof projects.listManagedProjects>>["projects"][number] | undefined;
    if (ref.slug !== undefined) {
      const found = await projects.getProject(ref.slug, ownerScope);
      project = found.ok ? found.project : undefined;
    } else if (ref.project !== undefined) {
      const wanted = resolve(ref.project);
      const { projects: list } = await projects.listManagedProjects({ ownerScope });
      project = list.find((candidate) => resolve(candidate.localPath) === wanted);
    }
    if (!project) throw new SourceControlError("not_a_project");
    const dir = await projects.resolveProjectWorkingDirectory(project);
    if (!dir) throw new SourceControlError("not_a_project");
    return { dir, project: { slug: project.slug, ...(project.id ? { id: project.id } : {}), ...(project.github ? { github: { owner: project.github.owner, repo: project.github.repo, htmlUrl: project.github.htmlUrl } } : {}) } };
  };
}

/** Figma 3h.1 / 83.7: `/api/studio/source-control/{status,diff,commit,push,pull}`. Owner only, behind the flag. */
export function createStudioSourceControlRoutes(options: {
  principal(c: Context): RequestPrincipal | null;
  isOwner(principal: RequestPrincipal): boolean;
  flagOn(): Promise<boolean>;
  resolveProject: ProjectResolver;
  sourceControl: StudioSourceControl;
  listPullRequests: PullRequestLister;
  /** The Review shelf's `pr` fact; without it the route answers 503. */
  prFacts?: StudioPrFacts;
  /** 3h.1 "Ask claude to write the message"; without it the route answers 503. */
  commitMessageDrafter?: CommitMessageDrafter;
}) {
  const routes = new Hono();
  const limit = bodyLimit({ maxSize: BODY_LIMIT_BYTES, onError: (c) => c.json({ error: "invalid_request" }, 413) });

  async function guard(c: Context): Promise<RequestPrincipal | Response> {
    c.header("Cache-Control", "no-store");
    let on = false;
    try {
      on = await options.flagOn();
    } catch (error: unknown) {
      console.warn("[studio-source-control] flag unavailable", error instanceof Error ? error.name : typeof error);
    }
    if (!on) return c.json({ error: "unavailable" }, 503);
    let principal: RequestPrincipal | null;
    try {
      principal = options.principal(c);
    } catch (error: unknown) {
      console.warn("[studio-source-control] principal unavailable", error instanceof Error ? error.name : typeof error);
      return c.json({ error: "unavailable" }, 503);
    }
    if (!principal) return c.json({ error: "unauthorized" }, 401);
    if (!options.isOwner(principal)) return c.json({ error: "forbidden" }, 403);
    return principal;
  }

  function failure(c: Context, error: unknown): Response {
    if (error instanceof SourceControlError) return c.json({ error: error.code }, STATUS_BY_CODE[error.code]);
    console.warn("[studio-source-control] request failed", error instanceof Error ? error.name : typeof error);
    return c.json({ error: "unavailable" }, 503);
  }

  async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T> | null> {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch (error: unknown) {
      console.warn("[studio-source-control] body unreadable", error instanceof Error ? error.name : typeof error);
      return null;
    }
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  routes.get("/api/studio/source-control/status", async (c) => {
    const principal = await guard(c);
    if (principal instanceof Response) return principal;
    const query = StudioSourceControlProjectQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "invalid_request" }, 400);
    try {
      const { dir } = await options.resolveProject(query.data, principal);
      return c.json(StudioSourceControlStatusSchema.parse(await options.sourceControl.status(dir)));
    } catch (error: unknown) {
      return failure(c, error);
    }
  });

  routes.get("/api/studio/source-control/diff", async (c) => {
    const principal = await guard(c);
    if (principal instanceof Response) return principal;
    const query = StudioSourceControlDiffQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "invalid_request" }, 400);
    try {
      const { dir } = await options.resolveProject(query.data, principal);
      return c.json(StudioSourceControlDiffSchema.parse(await options.sourceControl.diff(dir, query.data.path)));
    } catch (error: unknown) {
      return failure(c, error);
    }
  });

  routes.post("/api/studio/source-control/commit", limit, async (c) => {
    const principal = await guard(c);
    if (principal instanceof Response) return principal;
    const request = await body(c, StudioSourceControlCommitRequestSchema);
    if (!request) return c.json({ error: "invalid_request" }, 400);
    try {
      const { dir } = await options.resolveProject(request, principal);
      return c.json(StudioSourceControlCommitResponseSchema.parse(await options.sourceControl.commit(dir, request.message, request.paths)));
    } catch (error: unknown) {
      return failure(c, error);
    }
  });

  for (const action of ["push", "pull"] as const) {
    routes.post(`/api/studio/source-control/${action}`, limit, async (c) => {
      const principal = await guard(c);
      if (principal instanceof Response) return principal;
      const request = await body(c, StudioSourceControlRemoteRequestSchema);
      if (!request) return c.json({ error: "invalid_request" }, 400);
      try {
        const { dir } = await options.resolveProject(request, principal);
        await options.sourceControl[action](dir);
        return c.json({ ok: true });
      } catch (error: unknown) {
        return failure(c, error);
      }
    });
  }

  routes.get("/api/studio/source-control/pull-request", async (c) => {
    const principal = await guard(c);
    if (principal instanceof Response) return principal;
    const query = StudioSourceControlProjectQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "invalid_request" }, 400);
    try {
      const { dir, project } = await options.resolveProject(query.data, principal);
      const { branch, hasRemote } = await options.sourceControl.branchInfo(dir);
      const github = project.github;
      if (!github) return c.json(StudioSourceControlPullRequestResponseSchema.parse({ pullRequest: null, canOpen: false }));
      let pullRequest = null;
      try {
        const open = branch === "detached" ? undefined : (await options.listPullRequests(project.slug, principal)).find((pr) => pr.headRef === branch);
        const base = github.htmlUrl && /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(github.htmlUrl) ? github.htmlUrl : null;
        if (open) pullRequest = { number: open.number, title: open.title.slice(0, 300), ...(base ? { url: `${base}/pull/${open.number}` } : {}) };
      } catch (error: unknown) {
        // The row just shows no PR when GitHub can't be read; opening one reports its own failure.
        console.warn("[studio-source-control] pull requests unavailable", error instanceof Error ? error.name : typeof error);
      }
      return c.json(StudioSourceControlPullRequestResponseSchema.parse({ pullRequest, canOpen: hasRemote && branch !== "detached" }));
    } catch (error: unknown) {
      return failure(c, error);
    }
  });

  // The button's "Ask <label> to write the message", or disabled with a reason when nothing can draft (t1jb).
  routes.get("/api/studio/source-control/commit-message/agent", async (c) => {
    const principal = await guard(c);
    if (principal instanceof Response) return principal;
    const drafter = options.commitMessageDrafter;
    if (!drafter) return c.json({ error: "unavailable" }, 503);
    const query = StudioSourceControlProjectQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "invalid_request" }, 400);
    try {
      const { project } = await options.resolveProject(query.data, principal);
      // A drafter without the lookup (WS-5 phase A) drafts on Matrix AI only.
      if (!drafter.describeDefaultRoute) return c.json(StudioSourceControlDraftAgentResponseSchema.parse({ ready: true, label: "Matrix", reason: null, harness: null }));
      const route = await drafter.describeDefaultRoute({ owner: { type: "personal", ownerId: principal.userId }, ...(project.id ? { projectId: project.id } : {}), signal: c.req.raw.signal });
      return c.json(StudioSourceControlDraftAgentResponseSchema.parse(draftAgentAnswer(route)));
    } catch (error: unknown) {
      return failure(c, error);
    }
  });

  routes.post("/api/studio/source-control/commit-message", limit, async (c) => {
    const principal = await guard(c);
    if (principal instanceof Response) return principal;
    const drafter = options.commitMessageDrafter;
    if (!drafter) return c.json({ error: "unavailable" }, 503);
    const request = await body(c, StudioSourceControlCommitMessageRequestSchema);
    if (!request) return c.json({ error: "invalid_request" }, 400);
    try {
      const { dir, project } = await options.resolveProject(request, principal);
      const diff = await options.sourceControl.commitDiff(dir, request.paths);
      let drafted: { subject: string; body: string };
      try {
        drafted = await drafter.draft({ owner: { type: "personal", ownerId: principal.userId }, diff, ...(project.id ? { projectId: project.id } : {}), signal: c.req.raw.signal });
      } catch (error: unknown) {
        const code = draftFailureCode(error);
        return c.json({ error: code }, STATUS_BY_CODE[code]);
      }
      return c.json(StudioSourceControlCommitMessageResponseSchema.parse(drafted));
    } catch (error: unknown) {
      return failure(c, error);
    }
  });

  // Read-only, but a batch of up to 64 folders, so a POST body rather than a long query string.
  routes.post("/api/studio/source-control/pr-facts", bodyLimit({ maxSize: PR_FACTS_BODY_LIMIT_BYTES, onError: (c) => c.json({ error: "invalid_request" }, 413) }), async (c) => {
    const principal = await guard(c);
    if (principal instanceof Response) return principal;
    if (!options.prFacts) return c.json({ error: "unavailable" }, 503);
    const request = await body(c, StudioPrFactsRequestSchema);
    if (!request) return c.json({ error: "invalid_request" }, 400);
    try {
      return c.json(StudioPrFactsResponseSchema.parse({ facts: await options.prFacts.lookup(request.folders) }));
    } catch (error: unknown) {
      return failure(c, error);
    }
  });

  routes.post("/api/studio/source-control/pull-request", limit, async (c) => {
    const principal = await guard(c);
    if (principal instanceof Response) return principal;
    const request = await body(c, StudioSourceControlRemoteRequestSchema);
    if (!request) return c.json({ error: "invalid_request" }, 400);
    try {
      const { dir, project } = await options.resolveProject(request, principal);
      if (!project.github) throw new SourceControlError("github_unavailable");
      const pullRequest = await options.sourceControl.createPullRequest(dir, project.github);
      return c.json(StudioSourceControlCreatePullRequestResponseSchema.parse({ pullRequest }));
    } catch (error: unknown) {
      return failure(c, error);
    }
  });

  return routes;
}
