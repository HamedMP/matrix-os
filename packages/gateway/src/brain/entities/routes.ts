import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { BrainEntityDecisionSchema, BrainEntityListQuerySchema, BrainEntityUpdateSchema } from "@matrix-os/contracts/brain";
import { BrainError, brainErrorResponse } from "../errors.js";
import type { BrainFeatureGate } from "../flags.js";
import type { BrainEntityRepository } from "./repository.js";

const tooLarge = (c: Context) => c.json(brainErrorResponse("too_large").body, 413);
const IdSchema = z.string().uuid();

/** What Brain learned (7B-L2): list, per-currency subscription totals, confirm or dismiss. */
export function createBrainEntityRoutes(repository: () => BrainEntityRepository, owner: (c: Context) => string, flags: BrainFeatureGate): Hono {
  const app = new Hono();
  app.use("/entities/*", async (_c, next) => {
    if (!(await flags.isEnabled("brain_personal_apps"))) throw new BrainError("unavailable");
    await next();
  });
  app.use("/entities", async (_c, next) => {
    if (!(await flags.isEnabled("brain_personal_apps"))) throw new BrainError("unavailable");
    await next();
  });
  app.get("/entities", async (c) => {
    const filter = BrainEntityListQuerySchema.parse({ kind: c.req.query("kind"), status: c.req.query("status"), limit: c.req.query("limit"), cursor: c.req.query("cursor") });
    return c.json(await repository().listPage(owner(c), filter));
  });
  app.get("/entities/subscription-totals", async (c) => c.json({ totals: await repository().subscriptionTotals(owner(c)) }));
  // A stale revision throws BrainEntityConflict, answered 409 with the current entity by the Brain error mapper.
  for (const decision of ["confirm", "dismiss"] as const) {
    app.post(`/entities/:id/${decision}`, bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
      const id = IdSchema.parse(c.req.param("id"));
      const input = BrainEntityDecisionSchema.parse(await c.req.json());
      return c.json({ entity: await repository().decide(owner(c), id, decision, input.baseRevision) });
    });
  }
  app.patch("/entities/:id", bodyLimit({ maxSize: 8 * 1024, onError: tooLarge }), async (c) => {
    const id = IdSchema.parse(c.req.param("id"));
    const input = BrainEntityUpdateSchema.parse(await c.req.json());
    const { baseRevision, ...correction } = input;
    return c.json({ entity: await repository().update(owner(c), id, correction, baseRevision) });
  });
  return app;
}
