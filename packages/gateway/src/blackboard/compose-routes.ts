/**
 * Compose routes (spec 2797 → Gateway API → REST; Auth matrix). The owner,
 * from the shell (never an agent run's bearer), the blackboard gate, Zod at
 * the boundary, a 16 KB body limit on every mutating route, fixed messages.
 * `POST /compose` answers 202 with the turn id; the turn runs on and the shell
 * follows it over `compose.*` frames or `GET /compose/:turnId`.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { NodeIdSchema, TurnIdSchema, ViewIdSchema } from "@matrix-os/contracts/blackboard";
import type { RequestPrincipal } from "../request-principal.js";
import { COMPOSE_MESSAGES, type ComposeService } from "./compose.js";
import { ComposeModelSchema, ComposeRefusal } from "./compose-routing.js";
import { MAX_HISTORY } from "./compose-store.js";
import { ComposeLimitError } from "./compose-turns.js";
import { BadRequestError, body, fail, requireOwner, tooLarge, UnavailableError, type BlackboardRouteDeps } from "./routes.js";

const LIMIT = 16 * 1024;
const ROUTES_TIMEOUT_MS = 10_000;

const Schemas = {
  compose: z.strictObject({
    text: z.string().trim().min(1).max(8_000),
    voice: z.boolean().optional(),
    model: ComposeModelSchema.default("auto"),
    context: z.strictObject({
      viewId: ViewIdSchema.optional(),
      nodeIds: z.array(NodeIdSchema).max(50).optional(),
      appId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional(),
    }).default({}),
  }),
  answer: z.strictObject({ questionId: z.string().regex(/^q_[a-f0-9]{16}$/), answer: z.string().trim().min(1).max(2_000) }),
  stop: z.strictObject({}),
  history: z.strictObject({
    viewId: ViewIdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(MAX_HISTORY).default(20),
  }),
};

const LIMIT_REPLIES: Record<ComposeLimitError["code"], { status: 409 | 429 | 503; error: string }> = {
  view_busy: { status: 409, error: "Matrix is already changing this view." },
  owner_busy: { status: 429, error: "Matrix is already working on three changes. Try again when one finishes." },
  rate_limited: { status: 429, error: "Too many changes in a minute. Try again shortly." },
  full: { status: 429, error: "Matrix is busy. Try again shortly." },
  closed: { status: 503, error: "Blackboard request failed" },
};

class ForbiddenCallerError extends Error {}

export interface ComposeRouteDeps extends Pick<BlackboardRouteDeps, "gate" | "getUserId"> {
  /** Null when this runtime has no AI provider reader: compose answers 503. */
  compose: ComposeService | null;
  getPrincipal?: (c: Context) => RequestPrincipal;
  /** False for callers that are not the owner's shell, such as an agent run's bearer. */
  isComposeCaller?: (c: Context) => boolean;
}

function turnParam(c: Context): string {
  const parsed = TurnIdSchema.safeParse(c.req.param("turnId"));
  if (!parsed.success) throw new BadRequestError();
  return parsed.data;
}

/** `stop` takes no body; an empty one or `{}` is accepted. */
async function emptyBody(c: Context): Promise<void> {
  const raw = (await c.req.text()).trim();
  if (!raw) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) throw new BadRequestError();
    throw error;
  }
  if (!Schemas.stop.safeParse(parsed).success) throw new BadRequestError();
}

function composeFail(c: Context, error: unknown) {
  if (error instanceof ForbiddenCallerError) return c.json({ error: "Compose is available from the composer only." }, 403);
  if (error instanceof ComposeRefusal) {
    const message = error.code === "no_budget" ? COMPOSE_MESSAGES.no_budget : "No AI model is ready. Connect one in Settings, under Agents & providers.";
    return c.json({ error: message, code: error.code, settings: "agents-and-providers" }, 422);
  }
  if (error instanceof ComposeLimitError) {
    const reply = LIMIT_REPLIES[error.code];
    return c.json({ error: reply.error, code: error.code }, reply.status);
  }
  return fail(c, error);
}

export function createComposeRoutes(deps: ComposeRouteDeps): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: LIMIT, onError: tooLarge });

  const handle = (run: (c: Context, userId: string, compose: ComposeService) => Promise<Response>) => async (c: Context) => {
    try {
      const userId = await requireOwner(deps, c);
      if (deps.isComposeCaller && !deps.isComposeCaller(c)) throw new ForbiddenCallerError();
      if (!deps.compose) throw new UnavailableError();
      return await run(c, userId, deps.compose);
    } catch (error) {
      return composeFail(c, error);
    }
  };

  app.get("/compose/routes", handle(async (c, _userId, compose) => c.json({ routes: await compose.routes(AbortSignal.timeout(ROUTES_TIMEOUT_MS)) })));

  app.post("/compose", limit, handle(async (c, userId, compose) => {
    const input = await body(c, Schemas.compose);
    if (!deps.getPrincipal) throw new UnavailableError();
    const { turnId } = await compose.start({
      ownerId: userId, principal: deps.getPrincipal(c), text: input.text, model: input.model,
      context: { ...(input.context.viewId ? { viewId: input.context.viewId } : {}), ...(input.context.nodeIds ? { nodeIds: input.context.nodeIds } : {}) },
    });
    return c.json({ turnId }, 202);
  }));

  app.get("/compose/history", handle(async (c, userId, compose) => {
    const parsed = Schemas.history.safeParse(c.req.query());
    if (!parsed.success) throw new BadRequestError();
    const { viewId, limit } = parsed.data;
    return c.json({ turns: await compose.history(userId, { ...(viewId ? { viewId } : {}), limit }) });
  }));

  app.get("/compose/:turnId", handle(async (c, userId, compose) => {
    const state = compose.get(userId, turnParam(c));
    return state ? c.json(state) : c.json({ error: "Not found" }, 404);
  }));

  app.post("/compose/:turnId/answer", limit, handle(async (c, userId, compose) => {
    const turnId = turnParam(c);
    const input = await body(c, Schemas.answer);
    const result = compose.answer(userId, turnId, input.questionId, input.answer);
    if (result === "not_found") return c.json({ error: "Not found" }, 404);
    if (result === "stale") return c.json({ error: "That question is no longer open." }, 409);
    return c.json({ ok: true });
  }));

  app.post("/compose/:turnId/stop", limit, handle(async (c, userId, compose) => {
    const turnId = turnParam(c);
    await emptyBody(c);
    return compose.stop(userId, turnId) ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404);
  }));

  return app;
}
