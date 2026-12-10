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
  type StudioSourceControlErrorCode,
  type StudioSourceControlProjectRef,
} from "@matrix-os/contracts/studio";
import { createProjectManager } from "../project-manager.js";
import { ownerScopeFromPrincipal, type RequestPrincipal } from "../request-principal.js";
import { SourceControlError, type StudioSourceControl } from "./git-repo.js";

const BODY_LIMIT_BYTES = 16 * 1024;

const STATUS_BY_CODE: Record<StudioSourceControlErrorCode, 400 | 404 | 409 | 429 | 503> = {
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
};

/** The registered, eligible project named by slug or folder path; never a folder the registry doesn't name. */
export type ProjectResolver = (ref: StudioSourceControlProjectRef, principal: RequestPrincipal) => Promise<string>;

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
    return dir;
  };
}

/** Figma 3h.1 / 83.7: `/api/studio/source-control/{status,diff,commit,push,pull}`. Owner only, behind the flag. */
export function createStudioSourceControlRoutes(options: {
  principal(c: Context): RequestPrincipal | null;
  isOwner(principal: RequestPrincipal): boolean;
  flagOn(): Promise<boolean>;
  resolveProject: ProjectResolver;
  sourceControl: StudioSourceControl;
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
      const dir = await options.resolveProject(query.data, principal);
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
      const dir = await options.resolveProject(query.data, principal);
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
      const dir = await options.resolveProject(request, principal);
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
        const dir = await options.resolveProject(request, principal);
        await options.sourceControl[action](dir);
        return c.json({ ok: true });
      } catch (error: unknown) {
        return failure(c, error);
      }
    });
  }

  return routes;
}
