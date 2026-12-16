/**
 * `POST /api/blackboard/starters/:id` (spec 2797 → Decisions → Empty first
 * board). Copies a starter space into the owner's space as the owner's own
 * action: owner principal, the `blackboard-shell` gate, a validated id and
 * mutation id, a body limit, and fixed client errors. A missing or broken
 * template is a server problem (503), never "not found".
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { BadRequestError, body, fail, requireOwner, tooLarge, UnavailableError, type BlackboardRouteDeps } from "./routes.js";
import type { BlackboardService } from "./service.js";
import { installStarter, StarterIdSchema, StarterTemplateError, type Starter, type StarterId } from "./starters.js";

const STARTER_BODY_LIMIT = 1024;
const InstallSchema = z.strictObject({ mutationId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });

export interface StarterRouteDeps extends Pick<BlackboardRouteDeps, "gate" | "getUserId"> {
  service: Pick<BlackboardService, "repository" | "committed">;
  starters: { load(id: StarterId): Promise<Starter> };
  log: { warn(message: string, detail?: Record<string, string>): void };
}

export function createStarterRoutes(deps: StarterRouteDeps): Hono {
  const app = new Hono();
  app.post("/starters/:id", bodyLimit({ maxSize: STARTER_BODY_LIMIT, onError: tooLarge }), async (c: Context) => {
    try {
      const ownerId = await requireOwner(deps, c);
      const id = StarterIdSchema.safeParse(c.req.param("id"));
      if (!id.success) throw new BadRequestError();
      const input = await body(c, InstallSchema);
      let starter: Starter;
      try {
        starter = await deps.starters.load(id.data);
      } catch (error) {
        if (!(error instanceof StarterTemplateError)) throw error;
        deps.log.warn("[blackboard/starters] starter template unavailable", { starter: id.data, reason: error.reason });
        throw new UnavailableError();
      }
      const result = await installStarter(deps.service.repository, ownerId, starter, input);
      if (result.created) {
        deps.service.committed(ownerId, { viewId: result.viewId, revision: 1, created: true, ops: [], spaceRevision: result.space.revision });
      }
      return c.json(result, result.created ? 201 : 200);
    } catch (error) {
      return fail(c, error);
    }
  });
  return app;
}
