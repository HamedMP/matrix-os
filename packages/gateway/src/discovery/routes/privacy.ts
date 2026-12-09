import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod/v4";
import {
  EraseRequestSchema,
  FindingIdSchema,
  InterviewIdSchema,
  NameRevealDecisionSchema,
  NameRevealIdSchema,
  NameRevealRequestSchema,
  ParticipantIdSchema,
  ProgrammeIdSchema,
  UpdateParticipantLabelsSchema,
  UpdateSettingsRequestSchema,
} from "@matrix-os/contracts/discovery";
import { DiscoveryError } from "../errors.js";
import { requireAdmin, type DiscoveryPrincipalResolver } from "../principal.js";
import type { PrivacyService } from "../privacy-service.js";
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

/** Privacy settings, People and roles, erase, name requests and withdraw (R12, R38b, R39, R43). */
export function registerPrivacyRoutes(app: Hono, deps: { privacy: PrivacyService; programmes: ProgrammeService; resolveActor: DiscoveryPrincipalResolver; jsonLimit: MiddlewareHandler }): void {
  const programme = async (c: Context) => {
    const pid = parse(ProgrammeIdSchema, c.req.param("pid"));
    await deps.programmes.getRow(pid);
    return pid;
  };
  const member = (c: Context) => {
    const actor = deps.resolveActor(c);
    if (actor.actorId.startsWith("participant:")) throw new DiscoveryError("forbidden");
    return actor;
  };

  app.get("/privacy", async (c) => {
    requireAdmin(deps.resolveActor(c));
    return c.json(await deps.privacy.overview());
  });

  app.put("/settings", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const request = parse(UpdateSettingsRequestSchema, await body(c));
    return c.json(await deps.privacy.updateSettings(request.baseRevision, request.settings));
  });

  app.get("/programmes/:pid/participants", async (c) => {
    requireAdmin(deps.resolveActor(c));
    return c.json({ items: await deps.privacy.participants(await programme(c)) });
  });

  app.patch("/programmes/:pid/participants/:id", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const pid = await programme(c);
    const id = parse(ParticipantIdSchema, c.req.param("id"));
    const request = parse(UpdateParticipantLabelsSchema, await body(c));
    return c.json(await deps.privacy.updateLabels(pid, id, request.baseRevision, request));
  });

  app.post("/programmes/:pid/participants/:id/erase", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const pid = await programme(c);
    const id = parse(ParticipantIdSchema, c.req.param("id"));
    parse(EraseRequestSchema, await body(c));
    return c.json(await deps.privacy.erase(pid, id));
  });

  app.post("/programmes/:pid/findings/:fid/name-requests", deps.jsonLimit, async (c) => {
    const actor = requireAdmin(deps.resolveActor(c));
    const pid = await programme(c);
    const fid = parse(FindingIdSchema, c.req.param("fid"));
    const request = parse(NameRevealRequestSchema, await body(c));
    return c.json(await deps.privacy.askName(pid, fid, actor.actorId, request.reason), 201);
  });

  app.get("/programmes/:pid/interviews/:iid/name-requests", async (c) => {
    requireAdmin(deps.resolveActor(c));
    const pid = await programme(c);
    return c.json({ items: await deps.privacy.nameSummary(pid, parse(InterviewIdSchema, c.req.param("iid"))) });
  });

  app.get("/me/name-requests", async (c) => {
    const actor = member(c);
    return c.json({ items: await deps.privacy.myNameRequests(actor.actorId) });
  });

  app.post("/me/name-requests/:id", deps.jsonLimit, async (c) => {
    const actor = member(c);
    const id = parse(NameRevealIdSchema, c.req.param("id"));
    const request = parse(NameRevealDecisionSchema, await body(c));
    await deps.privacy.decideName(actor.actorId, id, request.decision);
    return c.json({ ok: true });
  });

  app.post("/programmes/:pid/withdraw", deps.jsonLimit, async (c) => {
    const actor = member(c);
    const pid = await programme(c);
    parse(EraseRequestSchema, await body(c));
    await deps.privacy.withdraw(pid, actor.actorId, "matrix");
    return c.json({ ok: true });
  });
}
