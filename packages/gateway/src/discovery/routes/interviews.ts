import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod/v4";
import {
  CreateInterviewRequestSchema,
  InterviewIdSchema,
  InterviewTransitionRequestSchema,
  InvitationBatchSchema,
  ProgrammeIdSchema,
  RemindRequestSchema,
  UpdateInterviewRequestSchema,
  DEFAULT_VOICE_PERSONAS, InvitationFilterSchema } from "@matrix-os/contracts/discovery";
import { DiscoveryError } from "../errors.js";
import type { InterviewService } from "../interview-service.js";
import { requireAdmin, type DiscoveryPrincipalResolver } from "../principal.js";
import type { ProgrammeService } from "../programme-service.js";
import type { DiscoveryPublicLinksPort } from "../public-links.js";

/** swarm-stub: WS-14 `voice.capabilities().talk.personas`. */
export type VoicePersonasPort = () => Promise<readonly string[]>;

export interface InterviewRouteDeps {
  interviews: InterviewService;
  programmes: ProgrammeService;
  resolveActor: DiscoveryPrincipalResolver;
  jsonLimit: MiddlewareHandler;
  personas?: VoicePersonasPort;
  links?: DiscoveryPublicLinksPort | null;
  /** The "Email codes for outside respondents" setting (R38), read when a link is created. */
  emailCodes?: () => Promise<boolean>;
}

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

/** `/programmes/:pid/interviews/...` (spec 2790 R4, R5). Lock order is programme → interview. */
export function registerInterviewRoutes(app: Hono, deps: InterviewRouteDeps): void {
  const ids = async (c: Context, withInterview: boolean) => {
    const pid = parse(ProgrammeIdSchema, c.req.param("pid"));
    await deps.programmes.getRow(pid);
    const iid = withInterview ? parse(InterviewIdSchema, c.req.param("iid")) : "";
    return { pid, iid };
  };

  app.get("/voice/personas", async (c) => {
    deps.resolveActor(c);
    const personas = deps.personas ? await deps.personas() : DEFAULT_VOICE_PERSONAS;
    return c.json({ items: personas.slice(0, 20) });
  });

  app.get("/programmes/:pid/interviews", async (c) => {
    deps.resolveActor(c);
    const { pid } = await ids(c, false);
    return c.json({ items: await deps.interviews.list(pid), nextCursor: null });
  });

  app.post("/programmes/:pid/interviews", deps.jsonLimit, async (c) => {
    const actor = requireAdmin(deps.resolveActor(c));
    const { pid } = await ids(c, false);
    const request = parse(CreateInterviewRequestSchema, await body(c));
    return c.json(await deps.interviews.create(pid, actor.actorId, request.draft), 201);
  });

  app.get("/programmes/:pid/interviews/:iid", async (c) => {
    deps.resolveActor(c);
    const { pid, iid } = await ids(c, true);
    return c.json(await deps.interviews.get(pid, iid));
  });

  app.put("/programmes/:pid/interviews/:iid", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, iid } = await ids(c, true);
    const request = parse(UpdateInterviewRequestSchema, await body(c));
    return c.json(await deps.interviews.update(pid, iid, request.baseRevision, request.draft));
  });

  app.post("/programmes/:pid/interviews/:iid/publish", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, iid } = await ids(c, true);
    const request = parse(InterviewTransitionRequestSchema, await body(c));
    return c.json(await deps.interviews.publish(pid, iid, request.baseRevision));
  });

  app.post("/programmes/:pid/interviews/:iid/archive", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, iid } = await ids(c, true);
    const request = parse(InterviewTransitionRequestSchema, await body(c));
    return c.json(await deps.interviews.archive(pid, iid, request.baseRevision));
  });

  app.get("/programmes/:pid/interviews/:iid/links", async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, iid } = await ids(c, true);
    await deps.interviews.get(pid, iid);
    if (!deps.links) return c.json({ available: false, items: [] });
    return c.json({ available: true, items: await deps.links.list(iid) });
  });

  app.post("/programmes/:pid/interviews/:iid/links", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, iid } = await ids(c, true);
    const request = parse(z.strictObject({ expiresInDays: z.number().int().min(1).max(30).default(14) }), await body(c));
    const interview = await deps.interviews.get(pid, iid);
    // A public link only makes sense for a published interview that allows one (R4 Audience).
    if (interview.status !== "published" || !interview.draft.audience.publicLink) throw new DiscoveryError("invalid_request");
    if (!deps.links) throw new DiscoveryError("unavailable");
    // Email codes are the default and the fallback: only an explicit "off" asks for none.
    const emailCodes = deps.emailCodes ? await deps.emailCodes() : true;
    return c.json(await deps.links.create({ programmeId: pid, interviewId: iid, expiresInDays: request.expiresInDays, verification: emailCodes ? "email_code" : "none" }), 201);
  });

  app.post("/programmes/:pid/interviews/:iid/links/:slug/status", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, iid } = await ids(c, true);
    await deps.interviews.get(pid, iid);
    const slug = parse(z.string().regex(/^[a-z2-7]{26}$/), c.req.param("slug"));
    const request = parse(z.strictObject({ status: z.enum(["active", "paused", "revoked"]) }), await body(c));
    if (!deps.links) throw new DiscoveryError("unavailable");
    await deps.links.setStatus(slug, request.status);
    return c.json({ ok: true });
  });

  app.get("/programmes/:pid/invitations", async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid } = await ids(c, false);
    const filter = parse(InvitationFilterSchema, { ...(c.req.query("status") !== undefined ? { status: c.req.query("status") } : {}), ...(c.req.query("team") !== undefined ? { team: c.req.query("team") } : {}) });
    return c.json(await deps.interviews.programmeInvitations(pid, filter));
  });

  app.get("/programmes/:pid/interviews/:iid/invitations", async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, iid } = await ids(c, true);
    return c.json(await deps.interviews.invitations(pid, iid));
  });

  app.post("/programmes/:pid/interviews/:iid/invitations", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, iid } = await ids(c, true);
    const batch = parse(InvitationBatchSchema, await body(c));
    return c.json(await deps.interviews.invite(pid, iid, batch), 201);
  });

  app.post("/programmes/:pid/interviews/:iid/invitations/remind", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, iid } = await ids(c, true);
    const request = parse(RemindRequestSchema, await body(c));
    return c.json(await deps.interviews.remind(pid, iid, request.invitationIds));
  });
}
