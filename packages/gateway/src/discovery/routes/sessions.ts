import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod/v4";
import {
  AnswerRequestSchema,
  DeclineRequestSchema,
  DeleteSessionRequestSchema,
  EditSegmentRequestSchema,
  InterviewIdSchema,
  ProgrammeIdSchema,
  SessionControlRequestSchema,
  SessionIdSchema,
  ShareRequestSchema,
  StartSessionRequestSchema, TranscriptCursorSchema
} from "@matrix-os/contracts/discovery";
import { DiscoveryError } from "../errors.js";
import { requireAdmin, type DiscoveryPrincipalResolver, type DiscoveryRole } from "../principal.js";
import type { ProgrammeService } from "../programme-service.js";
import type { SessionService } from "../session-service.js";

export interface SessionRouteDeps {
  sessions: SessionService;
  programmes: ProgrammeService;
  resolveActor: DiscoveryPrincipalResolver;
  jsonLimit: MiddlewareHandler;
  /** Display name for a member principal (WS-11 roster); falls back to "Member". */
  displayName?: (actorId: string) => Promise<string>;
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

const SeqSchema = z.coerce.number().int().min(1).max(2000);

/**
 * Member interviews inside Matrix (R5 "answer in the __discover__ window", R7,
 * R8 text mode, R10). The principal must be the participant: another person's
 * session id answers 404. Programme admins read only shared transcripts.
 */
export function registerSessionRoutes(app: Hono, deps: SessionRouteDeps): void {
  const member = async (c: Context) => {
    const actor = deps.resolveActor(c);
    return { actorId: actor.actorId, role: actor.role, displayName: (await deps.displayName?.(actor.actorId)) ?? "Member" };
  };
  const interviewIds = async (c: Context, role: DiscoveryRole) => {
    const pid = parse(ProgrammeIdSchema, c.req.param("pid"));
    const iid = parse(InterviewIdSchema, c.req.param("iid"));
    try {
      await deps.programmes.getRow(pid);
    } catch (error: unknown) {
      if (role === "member" && error instanceof DiscoveryError && error.code === "not_found") throw new DiscoveryError("forbidden");
      throw error;
    }
    return { pid, iid };
  };

  app.get("/programmes/:pid/interviews/:iid/mine", async (c) => {
    const actor = await member(c);
    const { pid, iid } = await interviewIds(c, actor.role);
    return c.json(await deps.sessions.mine(pid, iid, actor.actorId, { allowUninvited: actor.role === "admin" }));
  });

  app.post("/programmes/:pid/interviews/:iid/sessions", deps.jsonLimit, async (c) => {
    const actor = await member(c);
    const { pid, iid } = await interviewIds(c, actor.role);
    const request = parse(StartSessionRequestSchema, await body(c));
    // Members answer only interviews they were invited to. An admin may start their own
    // ("Start my own interview"); the public-link path will pass allowCreate for its participants.
    return c.json(await deps.sessions.start(pid, iid, actor, { cardHash: request.consent.cardHash }, { allowCreate: actor.role === "admin" }), 201);
  });

  app.post("/programmes/:pid/interviews/:iid/decline", deps.jsonLimit, async (c) => {
    const actor = await member(c);
    const { pid, iid } = await interviewIds(c, actor.role);
    const request = parse(DeclineRequestSchema, await body(c));
    await deps.sessions.decline(pid, iid, actor, request.cardHash);
    return c.json({ ok: true });
  });

  app.get("/programmes/:pid/interviews/:iid/transcripts", async (c) => {
    const actor = requireAdmin(deps.resolveActor(c));
    const { pid, iid } = await interviewIds(c, actor.role);
    const cursor = c.req.query("cursor");
    return c.json(await deps.sessions.sharedTranscripts(pid, iid, cursor === undefined ? null : parse(TranscriptCursorSchema, cursor), undefined, actor.actorId));
  });

  app.get("/sessions/:sid", async (c) => {
    const actor = await member(c);
    return c.json(await deps.sessions.get(parse(SessionIdSchema, c.req.param("sid")), actor.actorId));
  });

  app.post("/sessions/:sid/answers", deps.jsonLimit, async (c) => {
    const actor = await member(c);
    const sid = parse(SessionIdSchema, c.req.param("sid"));
    const request = parse(AnswerRequestSchema, await body(c));
    return c.json(await deps.sessions.answer(sid, actor.actorId, request.baseRevision, request.text));
  });

  for (const action of ["pause", "resume", "end"] as const) {
    app.post(`/sessions/:sid/${action}`, deps.jsonLimit, async (c) => {
      const actor = await member(c);
      const sid = parse(SessionIdSchema, c.req.param("sid"));
      const request = parse(SessionControlRequestSchema, await body(c));
      return c.json(await deps.sessions.control(sid, actor.actorId, request.baseRevision, action));
    });
  }

  app.patch("/sessions/:sid/segments/:seq", deps.jsonLimit, async (c) => {
    const actor = await member(c);
    const sid = parse(SessionIdSchema, c.req.param("sid"));
    const seq = parse(SeqSchema, c.req.param("seq"));
    const request = parse(EditSegmentRequestSchema, await body(c));
    return c.json(await deps.sessions.editSegment(sid, actor.actorId, seq, request.baseRevision, request.text));
  });

  app.post("/sessions/:sid/share", deps.jsonLimit, async (c) => {
    const actor = await member(c);
    const sid = parse(SessionIdSchema, c.req.param("sid"));
    const request = parse(ShareRequestSchema, await body(c));
    return c.json(await deps.sessions.share(sid, actor.actorId, request.baseRevision, { showName: request.showName, keepAudio: request.keepAudio }, actor.role));
  });

  app.delete("/sessions/:sid", deps.jsonLimit, async (c) => {
    const actor = await member(c);
    const sid = parse(SessionIdSchema, c.req.param("sid"));
    parse(DeleteSessionRequestSchema, await body(c));
    await deps.sessions.deleteEverything(sid, actor.actorId);
    return c.json({ ok: true });
  });
}
