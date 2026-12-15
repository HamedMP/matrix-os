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
import { isRequestPrincipalError, mapRequestPrincipalError } from "../request-principal.js";
import { BlackboardConflictError, BlackboardNotFoundError, BlackboardValidationError } from "./repository.js";
import type { BlackboardService } from "./service.js";
import type { BlackboardGate } from "./flag.js";
import { composeView, ComposeFailedError } from "./compose.js";
import { chooseComposeRoute } from "./compose-route.js";
import { COMPOSE_TURN_ID, ComposeTurns } from "./compose-turns.js";
import { AppAiRoutesSchema } from "@matrix-os/contracts";
import { resolveViewSources, sampleSources } from "./sources.js";

const LIMITS = { spec: 256 * 1024, patch: 64 * 1024, small: 4 * 1024, delete: 1024 } as const;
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
  compose: z.strictObject({ text: z.string().trim().min(1).max(8_000), viewId: ViewIdSchema.optional() }),
  data: z.strictObject({}),
};

const COMPOSE_PER_MINUTE = 30;
const MAX_TRACKED_OWNERS = 64;

/** One compose turn at a time per owner, and at most 30 a minute. Both registries are capped. */
class ComposeLimiter {
  private readonly running = new Set<string>();
  private readonly started = new Map<string, number[]>();

  acquire(ownerId: string, now = Date.now()): boolean {
    const recent = (this.started.get(ownerId) ?? []).filter((at) => now - at < 60_000);
    if (this.running.has(ownerId) || recent.length >= COMPOSE_PER_MINUTE) return false;
    if (!this.started.has(ownerId) && this.started.size >= MAX_TRACKED_OWNERS) {
      const oldest = this.started.keys().next().value;
      if (oldest !== undefined) this.started.delete(oldest);
    }
    this.started.set(ownerId, [...recent, now]);
    this.running.add(ownerId);
    return true;
  }

  release(ownerId: string): void {
    this.running.delete(ownerId);
  }
}

export interface BlackboardRouteDeps {
  service: BlackboardService;
  gate: Pick<BlackboardGate, "isEnabled">;
  getUserId: (c: Context) => string;
  /** Calls another gateway route in-process as the same caller (sources, the owner's AI route). */
  internalFetch?: (c: Context, path: string, init?: { method?: string; body?: string }) => Promise<Response>;
}

class UnauthorizedError extends Error {}
class GateClosedError extends Error {}
class BadRequestError extends Error {}

function tooLarge(c: Context) {
  return c.json({ error: "Request body too large" }, 413);
}

async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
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

function fail(c: Context, error: unknown) {
  if (isRequestPrincipalError(error)) {
    const mapped = mapRequestPrincipalError(error, "Blackboard request failed");
    if (mapped.log) console.error("[blackboard/routes] Request principal misconfigured:", error.name);
    return c.json(mapped.body, mapped.status);
  }
  if (error instanceof UnauthorizedError) return c.json({ error: "Unauthorized" }, 401);
  if (error instanceof GateClosedError || error instanceof BlackboardNotFoundError) return c.json({ error: "Not found" }, 404);
  if (error instanceof BadRequestError) return c.json({ error: "Invalid request" }, 400);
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

export function createBlackboardRoutes(deps: BlackboardRouteDeps): Hono {
  const app = new Hono();
  const limit = (maxSize: number) => bodyLimit({ maxSize, onError: tooLarge });

  async function owner(c: Context): Promise<string> {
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

  const handle = (run: (c: Context, userId: string) => Promise<Response>) => async (c: Context) => {
    try {
      return await run(c, await owner(c));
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

  app.get("/blocks", handle(async (c) => c.json(deps.service.blocks())));

  app.post("/views/:id/data", limit(LIMITS.small), handle(async (c, userId) => {
    const id = param(c);
    await body(c, Schemas.data);
    if (!deps.internalFetch) throw new Error("Blackboard data is not configured");
    const { view } = await deps.service.getView(userId, id);
    return c.json({ results: await resolveViewSources(view, (path) => deps.internalFetch!(c, path)) });
  }));

  const limiter = new ComposeLimiter();
  const turns = new ComposeTurns();
  app.post("/compose", limit(16 * 1024), handle(async (c, userId) => {
    const input = await body(c, Schemas.compose);
    if (!deps.internalFetch) throw new Error("Blackboard compose is not configured");
    if (!limiter.acquire(userId)) return c.json({ error: "Matrix is already working on this. Try again in a moment." }, 429);
    let started = false;
    try {
      const fetchInternal = (path: string) => deps.internalFetch!(c, path);
      const routesResponse = await fetchInternal("/api/bridge/ai/routes?app=blackboard");
      const routes = routesResponse.ok ? AppAiRoutesSchema.safeParse(await routesResponse.json()) : null;
      const route = routes?.success ? chooseComposeRoute(routes.data) : null;
      if (!route) return c.json({ error: "No AI model is ready. Connect one in Settings → Agents & providers.", issues: [] }, 422);
      // The model can take longer than the platform proxy's 30 s, so the turn runs on and the shell polls it.
      const turnId = turns.start(userId, async () => {
        try {
          const result = await composeView({
            repository: deps.service.repository,
            catalog: deps.service.catalog,
            ownerId: userId,
            text: input.text,
            ...(input.viewId ? { viewId: input.viewId } : {}),
            samples: () => sampleSources(fetchInternal),
            generate: async (prompt) => {
              const response = await deps.internalFetch!(c, "/api/bridge/ai", { method: "POST", body: JSON.stringify({ app: "blackboard", prompt, route }) });
              if (!response.ok) throw new Error(`AI route answered ${response.status}`);
              const answer = z.object({ text: z.string() }).parse(await response.json());
              return answer.text;
            },
          });
          deps.service.notifyComposed(userId, result);
          return { status: "done" as const, viewId: result.viewId, revision: result.revision, summary: result.summary };
        } catch (error) {
          if (error instanceof ComposeFailedError) {
            return {
              status: "failed" as const,
              error: error.reason === "model"
                ? "Matrix could not reach your AI model. Check AI providers in Settings."
                : "Matrix could not build that view. Try saying it another way.",
            };
          }
          console.warn("[blackboard/compose] turn failed:", error instanceof Error ? error.name : "UnknownError");
          return { status: "failed" as const, error: "Something went wrong. Try again." };
        } finally {
          limiter.release(userId);
        }
      });
      started = true;
      return c.json({ turnId }, 202);
    } finally {
      if (!started) limiter.release(userId);
    }
  }));

  app.get("/compose/:turnId", handle(async (c, userId) => {
    const turnId = c.req.param("turnId") ?? "";
    if (!COMPOSE_TURN_ID.test(turnId)) return c.json({ error: "Invalid request" }, 400);
    const state = turns.get(userId, turnId);
    return state ? c.json(state) : c.json({ error: "Not found" }, 404);
  }));
  return app;
}
