/**
 * `/api/blackboard` REST routes (spec 2797 → Gateway API → REST; Security →
 * Auth matrix). Every route: an owner principal (401 without), the
 * `blackboard-shell` gate (404 when off), Zod at the boundary, a body limit on
 * every mutating method including DELETE, and fixed client errors.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { JsonPatchSchema, SpacePatchSchema, ViewIdSchema, ViewKindSchema } from "@matrix-os/contracts/blackboard";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { BlackboardConflictError, BlackboardNotFoundError, BlackboardValidationError } from "./repository.js";
import type { BlackboardService } from "./service.js";
import type { BlackboardGate } from "./flag.js";
import type { SourceResolver } from "./sources.js";

const LIMITS = { spec: 256 * 1024, patch: 64 * 1024, data: 8 * 1024, small: 4 * 1024, delete: 1024 } as const;
const MutationId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const Schemas = {
  listQuery: z.strictObject({ kind: ViewKindSchema.optional(), limit: z.coerce.number().int().min(1).max(100).optional() }),
  versionsQuery: z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(50), before: z.coerce.number().int().min(1).optional() }),
  createView: z.strictObject({ kind: ViewKindSchema, name: z.string().trim().min(1).max(60), spec: z.record(z.string(), z.unknown()) }),
  patchView: z.strictObject({ baseRevision: z.int().min(1), mutationId: MutationId, ops: JsonPatchSchema, summary: z.string().trim().min(1).max(120) }),
  deleteView: z.strictObject({ baseRevision: z.int().min(1) }),
  patchSpace: z.strictObject({ baseRevision: z.int().min(1), mutationId: MutationId, patch: SpacePatchSchema }),
  restore: z.strictObject({ revision: z.int().min(1), mutationId: MutationId }),
  fork: z.strictObject({ name: z.string().trim().min(1).max(60) }),
  data: z.strictObject({
    sources: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/)).min(1).max(40),
    params: z.record(z.string().max(40), z.unknown()).optional(),
    state: z.record(z.string().max(40), z.unknown()).optional(),
  }),
};

export interface BlackboardRouteDeps {
  service: BlackboardService;
  gate: Pick<BlackboardGate, "isEnabled">;
  getUserId: (c: Context) => string;
  /** The caller's principal, for the operations a view's sources run. Needed by the data route. */
  getPrincipal?: (c: Context) => RequestPrincipal;
  /** Resolves view sources (`sources.ts`). Without it the data route answers 503. */
  data?: SourceResolver;
}

export class UnavailableError extends Error {}
class UnauthorizedError extends Error {}
class GateClosedError extends Error {}
export class BadRequestError extends Error {}

export function tooLarge(c: Context) {
  return c.json({ error: "Request body too large" }, 413);
}

export async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new BadRequestError();
    throw error;
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new BadRequestError();
  return parsed.data;
}

function param(c: Context): string {
  const parsed = ViewIdSchema.safeParse(c.req.param("id"));
  if (!parsed.success) throw new BadRequestError();
  return parsed.data;
}

function query<T extends z.ZodType>(c: Context, schema: T): z.infer<T> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw new BadRequestError();
  return parsed.data;
}

export function fail(c: Context, error: unknown) {
  if (isRequestPrincipalError(error)) {
    const mapped = mapRequestPrincipalError(error, "Blackboard request failed");
    if (mapped.log) console.error("[blackboard/routes] Request principal misconfigured:", error.name);
    return c.json(mapped.body, mapped.status);
  }
  if (error instanceof UnauthorizedError) return c.json({ error: "Unauthorized" }, 401);
  if (error instanceof GateClosedError || error instanceof BlackboardNotFoundError) return c.json({ error: "Not found" }, 404);
  if (error instanceof BadRequestError) return c.json({ error: "Invalid request" }, 400);
  if (error instanceof UnavailableError) return c.json({ error: "Blackboard request failed" }, 503);
  if (error instanceof BlackboardConflictError) {
    const message = error.reason === "home-view" ? "Choose another home view before deleting this one." : "This view changed. Reload it and try again.";
    return c.json({ error: message, latestRevision: error.latestRevision }, 409);
  }
  if (error instanceof BlackboardValidationError) {
    const issues = error.issues.slice(0, 50).map(({ rule, message, nodeId }) => ({ rule, message, ...(nodeId ? { nodeId } : {}) }));
    return c.json({ error: "The view breaks a rule", issues }, 400);
  }
  console.error("[blackboard/routes] Request failed:", error instanceof Error ? error.name : "unknown");
  return c.json({ error: "Blackboard request failed" }, 500);
}

/** The owner of the request: 401 without one, 404 while the blackboard is off. */
export async function requireOwner(deps: Pick<BlackboardRouteDeps, "getUserId" | "gate">, c: Context): Promise<string> {
  let userId: string;
  try {
    userId = deps.getUserId(c);
  } catch (error) {
    if (isRequestPrincipalError(error)) throw error;
    throw new UnauthorizedError();
  }
  if (!userId) throw new UnauthorizedError();
  if (!(await deps.gate.isEnabled())) throw new GateClosedError();
  return userId;
}

export function createBlackboardRoutes(deps: BlackboardRouteDeps): Hono {
  const app = new Hono();
  const limit = (maxSize: number) => bodyLimit({ maxSize, onError: tooLarge });

  const handle = (run: (c: Context, userId: string) => Promise<Response>) => async (c: Context) => {
    try {
      return await run(c, await requireOwner(deps, c));
    } catch (error) {
      return fail(c, error);
    }
  };

  app.get("/space", handle(async (c, userId) => c.json(await deps.service.getSpace(userId))));
  app.patch("/space", limit(LIMITS.patch), handle(async (c, userId) => c.json(await deps.service.patchSpace(userId, await body(c, Schemas.patchSpace)))));

  app.get("/views", handle(async (c, userId) => c.json(await deps.service.listViews(userId, query(c, Schemas.listQuery)))));
  app.post("/views", limit(LIMITS.spec), handle(async (c, userId) => {
    const input = await body(c, Schemas.createView);
    return c.json(await deps.service.createView(userId, { ...input, author: "owner" }), 201);
  }));
  app.get("/views/:id", handle(async (c, userId) => c.json(await deps.service.getView(userId, param(c)))));
  app.patch("/views/:id", limit(LIMITS.patch), handle(async (c, userId) => {
    const id = param(c);
    return c.json(await deps.service.patchView(userId, id, { ...(await body(c, Schemas.patchView)), author: "owner" }));
  }));
  app.delete("/views/:id", limit(LIMITS.delete), handle(async (c, userId) => {
    const id = param(c);
    await deps.service.deleteView(userId, id, await body(c, Schemas.deleteView));
    return c.json({ ok: true });
  }));
  app.get("/views/:id/versions", handle(async (c, userId) => {
    const id = param(c);
    return c.json(await deps.service.listVersions(userId, id, query(c, Schemas.versionsQuery)));
  }));
  app.post("/views/:id/restore", limit(LIMITS.small), handle(async (c, userId) => {
    const id = param(c);
    return c.json(await deps.service.restoreView(userId, id, await body(c, Schemas.restore)));
  }));
  app.post("/views/:id/fork", limit(LIMITS.small), handle(async (c, userId) => {
    const id = param(c);
    return c.json(await deps.service.forkView(userId, id, await body(c, Schemas.fork)), 201);
  }));

  /** Resolves stored sources only: no ad-hoc operations (spec → Auth matrix). */
  app.post("/views/:id/data", limit(LIMITS.data), handle(async (c, userId) => {
    const id = param(c);
    const input = await body(c, Schemas.data);
    if (!deps.data || !deps.getPrincipal) throw new UnavailableError();
    const principal = deps.getPrincipal(c);
    const { view } = await deps.service.getView(userId, id);
    if (input.sources.some((name) => !Object.hasOwn(view.sources ?? {}, name))) throw new BadRequestError();
    const results = await deps.data.resolve({
      principal, viewId: id, view, names: [...new Set(input.sources)],
      scope: { ...(input.state ? { state: input.state } : {}), ...(input.params ? { params: input.params } : {}) },
    });
    return c.json(results);
  }));

  app.get("/blocks", handle(async (c) => c.json(deps.service.blocks())));
  return app;
}
