import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod/v4";
import { FindingIdSchema, IdeaIdSchema, IdeaInputSchema, IdeaStatusRequestSchema, MoveProjectRequestSchema, ProgrammeIdSchema, UpdateIdeaRequestSchema } from "@matrix-os/contracts/discovery";
import type { PatternLibrary } from "../pattern-library.js";
import { DiscoveryError } from "../errors.js";
import type { IdeaService } from "../idea-service.js";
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

/** Opportunities and ideas (spec 2790 R25, R26). Members read; admins change. */
export function registerIdeaRoutes(app: Hono, deps: { ideas: IdeaService; patterns: PatternLibrary; programmes: ProgrammeService; resolveActor: DiscoveryPrincipalResolver; jsonLimit: MiddlewareHandler }): void {
  const programme = async (c: Context) => {
    const pid = parse(ProgrammeIdSchema, c.req.param("pid"));
    await deps.programmes.getRow(pid);
    return pid;
  };

  app.get("/catalog/automations", async (c) => {
    deps.resolveActor(c);
    const pid = c.req.query("programmeId");
    if (pid !== undefined) {
      parse(ProgrammeIdSchema, pid);
      await deps.programmes.getRow(pid);
    }
    return c.json(await deps.patterns.list(pid ?? null));
  });

  app.get("/programmes/:pid/projects", async (c) => {
    deps.resolveActor(c);
    return c.json({ items: await deps.ideas.projects(await programme(c)) });
  });

  app.post("/programmes/:pid/projects/:id/move", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const pid = await programme(c);
    const request = parse(MoveProjectRequestSchema, await body(c));
    return c.json(await deps.ideas.moveProject(pid, parse(IdeaIdSchema, c.req.param("id")), request.baseRevision, request.stage));
  });

  app.get("/programmes/:pid/ideas", async (c) => {
    deps.resolveActor(c);
    return c.json({ items: await deps.ideas.list(await programme(c)) });
  });

  app.post("/programmes/:pid/ideas", deps.jsonLimit, async (c) => {
    const actor = requireAdmin(deps.resolveActor(c));
    const pid = await programme(c);
    const raw = await body(c);
    const fromFinding = z.strictObject({ findingId: FindingIdSchema }).safeParse(raw);
    if (fromFinding.success) return c.json(await deps.ideas.fromFinding(pid, actor.actorId, fromFinding.data.findingId, "You"), 201);
    return c.json(await deps.ideas.create(pid, actor.actorId, parse(IdeaInputSchema, raw), { kind: "person", name: "You" }), 201);
  });

  app.put("/programmes/:pid/ideas/:id", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const pid = await programme(c);
    const request = parse(UpdateIdeaRequestSchema, await body(c));
    return c.json(await deps.ideas.update(pid, parse(IdeaIdSchema, c.req.param("id")), request.baseRevision, request.input));
  });

  app.post("/programmes/:pid/ideas/:id/status", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const pid = await programme(c);
    const request = parse(IdeaStatusRequestSchema, await body(c));
    return c.json(await deps.ideas.setStatus(pid, parse(IdeaIdSchema, c.req.param("id")), request.baseRevision, request.status, request.status === "declined" ? request.reason : undefined));
  });
}
