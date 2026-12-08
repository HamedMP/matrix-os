import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod/v4";
import { PlaybookProgressRequestSchema, ProgrammeIdSchema, SaveReadinessRequestSchema } from "@matrix-os/contracts/discovery";
import type { AdoptionService } from "../adoption-service.js";
import { DiscoveryError } from "../errors.js";
import { requireAdmin, type DiscoveryPrincipalResolver } from "../principal.js";
import type { ProgrammeService } from "../programme-service.js";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new DiscoveryError("invalid_request");
  return result.data;
}

async function body(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (error: unknown) {
    if (error instanceof SyntaxError) throw new DiscoveryError("invalid_request");
    throw error;
  }
}

/** Readiness (R29), playbooks (R30) and maturity (R31). */
export function registerAdoptionRoutes(app: Hono, deps: { adoption: AdoptionService; programmes: ProgrammeService; resolveActor: DiscoveryPrincipalResolver; jsonLimit: MiddlewareHandler }): void {
  const programme = async (c: Context) => {
    const pid = parse(ProgrammeIdSchema, c.req.param("pid"));
    await deps.programmes.getRow(pid);
    return pid;
  };
  app.get("/programmes/:pid/readiness", async (c) => {
    requireAdmin(deps.resolveActor(c));
    return c.json(await deps.adoption.readiness(await programme(c)));
  });
  app.put("/programmes/:pid/readiness", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const pid = await programme(c);
    const request = parse(SaveReadinessRequestSchema, await body(c));
    return c.json(await deps.adoption.save(pid, request.baseRevision, request.answers, request.finish));
  });
  app.get("/programmes/:pid/maturity", async (c) => {
    deps.resolveActor(c);
    return c.json(await deps.adoption.maturity(await programme(c)));
  });
  app.get("/programmes/:pid/playbooks", async (c) => {
    deps.resolveActor(c);
    return c.json({ items: await deps.adoption.playbooks(await programme(c)) });
  });
  app.put("/programmes/:pid/playbooks/:id/progress", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const pid = await programme(c);
    const id = parse(z.string().regex(/^[a-z0-9-]{1,60}$/), c.req.param("id"));
    const request = parse(PlaybookProgressRequestSchema, await body(c));
    await deps.adoption.setProgress(pid, id, request.itemKey, request.done);
    return c.json({ ok: true });
  });
}
