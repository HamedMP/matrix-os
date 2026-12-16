/**
 * Routes that copy OS templates into the owner's space (spec 2797 → Today's
 * Matrix, rebuilt with views):
 * - `POST /api/blackboard/starters/:id` copies a starter space and makes it
 *   home (Decisions → Empty first board).
 * - `POST /api/blackboard/builtins/:id` returns the owner's copy of a
 *   built-in view (Chats), creating it on first use.
 * - `POST /api/blackboard/suggested/:id` adds a suggested app (Notes, Tasks,
 *   Inbox, Agent board, Money) as the owner's view, once.
 * Each is the owner's own action: owner principal, the `blackboard-shell`
 * gate, a validated id, a body limit and fixed client errors. A missing or
 * broken template is a server problem (503), never "not found".
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { BadRequestError, body, fail, requireOwner, tooLarge, UnavailableError, type BlackboardRouteDeps } from "./routes.js";
import type { BlackboardService } from "./service.js";
import { BuiltinViewIdSchema, ensureBuiltinView, type BuiltinViewId } from "./builtins.js";
import { installStarter, StarterIdSchema, StarterTemplateError, type Starter, type StarterId, type ViewTemplate } from "./starters.js";
import { addSuggestedApp, SuggestedAppIdSchema, type SuggestedAppId } from "./suggested.js";

const STARTER_BODY_LIMIT = 1024;
const InstallSchema = z.strictObject({ mutationId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });
const EnsureSchema = z.strictObject({});

export interface StarterRouteDeps extends Pick<BlackboardRouteDeps, "gate" | "getUserId"> {
  service: Pick<BlackboardService, "repository" | "committed">;
  starters: { load(id: StarterId): Promise<Starter> };
  builtins?: { load(id: BuiltinViewId): Promise<ViewTemplate> };
  suggested?: { load(id: SuggestedAppId): Promise<ViewTemplate> };
  log: { warn(message: string, detail?: Record<string, string>): void };
}

/** Reads a template; a missing or broken one is logged and answers 503. */
async function template<T>(deps: StarterRouteDeps, what: string, load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (!(error instanceof StarterTemplateError)) throw error;
    deps.log.warn("[blackboard/templates] template unavailable", { template: what, reason: error.reason });
    throw new UnavailableError();
  }
}

export function createStarterRoutes(deps: StarterRouteDeps): Hono {
  const app = new Hono();
  app.post("/starters/:id", bodyLimit({ maxSize: STARTER_BODY_LIMIT, onError: tooLarge }), async (c: Context) => {
    try {
      const ownerId = await requireOwner(deps, c);
      const id = StarterIdSchema.safeParse(c.req.param("id"));
      if (!id.success) throw new BadRequestError();
      const input = await body(c, InstallSchema);
      const starter = await template(deps, id.data, () => deps.starters.load(id.data));
      const result = await installStarter(deps.service.repository, ownerId, starter, input);
      if (result.created) {
        deps.service.committed(ownerId, { viewId: result.viewId, revision: 1, created: true, ops: [], spaceRevision: result.space.revision });
      }
      return c.json(result, result.created ? 201 : 200);
    } catch (error) {
      return fail(c, error);
    }
  });

  app.post("/builtins/:id", bodyLimit({ maxSize: STARTER_BODY_LIMIT, onError: tooLarge }), async (c: Context) => {
    try {
      const ownerId = await requireOwner(deps, c);
      const id = BuiltinViewIdSchema.safeParse(c.req.param("id"));
      if (!id.success) throw new BadRequestError();
      await body(c, EnsureSchema);
      const builtins = deps.builtins;
      if (!builtins) throw new UnavailableError();
      const view = await template(deps, id.data, () => builtins.load(id.data));
      const result = await ensureBuiltinView(deps.service.repository, ownerId, id.data, view);
      if (result.created) deps.service.committed(ownerId, { viewId: result.viewId, revision: 1, created: true, ops: [], spaceRevision: null });
      return c.json(result, result.created ? 201 : 200);
    } catch (error) {
      return fail(c, error);
    }
  });
  app.post("/suggested/:id", bodyLimit({ maxSize: STARTER_BODY_LIMIT, onError: tooLarge }), async (c: Context) => {
    try {
      const ownerId = await requireOwner(deps, c);
      const id = SuggestedAppIdSchema.safeParse(c.req.param("id"));
      if (!id.success) throw new BadRequestError();
      const input = await body(c, InstallSchema);
      const suggested = deps.suggested;
      if (!suggested) throw new UnavailableError();
      const view = await template(deps, `suggested/${id.data}`, () => suggested.load(id.data));
      const result = await addSuggestedApp(deps.service.repository, ownerId, id.data, view, input);
      if (result.created || result.spaceRevision !== null) {
        deps.service.committed(ownerId, { viewId: result.viewId, revision: result.created ? 1 : null, created: result.created, ops: [], spaceRevision: result.spaceRevision });
      }
      return c.json({ viewId: result.viewId, created: result.created, home: result.home }, result.created ? 201 : 200);
    } catch (error) {
      return fail(c, error);
    }
  });
  return app;
}
