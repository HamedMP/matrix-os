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
  StartSessionRequestSchema, TranscriptCursorSchema, VoiceReadyRequestSchema } from "@matrix-os/contracts/discovery";
import type { DiscoveryVoiceBridge } from "../voice-bridge.js";
import { DiscoveryError } from "../errors.js";
import { requireAdmin, type DiscoveryPrincipalResolver } from "../principal.js";
import type { ProgrammeService } from "../programme-service.js";
import type { SessionService } from "../session-service.js";
import type { AnalysisService } from "../analysis-service.js";

export interface SessionRouteDeps {
  sessions: SessionService;
  analysis?: AnalysisService;
  programmes: ProgrammeService;
  resolveActor: DiscoveryPrincipalResolver;
  jsonLimit: MiddlewareHandler;
  /** Display name for a member principal (WS-11 roster); falls back to "Member". */
  displayName?: (actorId: string) => Promise<string>;
  /** A4 voice answers; absent means every voice route answers voice_unavailable. */
  voice?: DiscoveryVoiceBridge;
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
    // Public-link respondents only arrive through the signed platform relay, never as a member principal.
    if (actor.actorId.startsWith("participant:")) throw new DiscoveryError("forbidden");
    return { actorId: actor.actorId, role: actor.role, displayName: (await deps.displayName?.(actor.actorId)) ?? "Member" };
  };
  const interviewIds = async (c: Context) => {
    const pid = parse(ProgrammeIdSchema, c.req.param("pid"));
    await deps.programmes.getRow(pid);
    return { pid, iid: parse(InterviewIdSchema, c.req.param("iid")) };
  };

  app.get("/programmes/:pid/interviews/:iid/mine", async (c) => {
    const actor = await member(c);
    const { pid, iid } = await interviewIds(c);
    return c.json(await deps.sessions.mine(pid, iid, actor.actorId));
  });

  app.post("/programmes/:pid/interviews/:iid/sessions", deps.jsonLimit, async (c) => {
    const actor = await member(c);
    const { pid, iid } = await interviewIds(c);
    const request = parse(StartSessionRequestSchema, await body(c));
    // Members answer only interviews they were invited to. An admin may start their own
    // ("Start my own interview"); the public-link path will pass allowCreate for its participants.
    return c.json(await deps.sessions.start(pid, iid, actor, { cardHash: request.consent.cardHash }, { allowCreate: actor.role === "admin" }), 201);
  });

  app.post("/programmes/:pid/interviews/:iid/decline", deps.jsonLimit, async (c) => {
    const actor = await member(c);
    const { pid, iid } = await interviewIds(c);
    const request = parse(DeclineRequestSchema, await body(c));
    await deps.sessions.decline(pid, iid, actor, request.cardHash);
    return c.json({ ok: true });
  });

  app.get("/programmes/:pid/interviews/:iid/transcripts", async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, iid } = await interviewIds(c);
    const cursor = c.req.query("cursor");
    return c.json(await deps.sessions.sharedTranscripts(pid, iid, cursor === undefined ? null : parse(TranscriptCursorSchema, cursor)));
  });

  app.get("/programmes/:pid/interviews/:iid/results", async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, iid } = await interviewIds(c);
    if (!deps.analysis) throw new DiscoveryError("unavailable");
    return c.json(await deps.analysis.results(pid, iid));
  });

  app.post("/programmes/:pid/interviews/:iid/analysis/rerun", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, iid } = await interviewIds(c);
    if (!deps.analysis) throw new DiscoveryError("unavailable");
    const queued = await deps.analysis.rerun(pid, iid);
    void deps.analysis.tick();
    return c.json({ queued });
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

  // A4 voice: a ticket for the voice module's socket, then "ready" speaks the current question.
  app.post("/sessions/:sid/voice", deps.jsonLimit, async (c) => {
    const actor = await member(c);
    const sid = parse(SessionIdSchema, c.req.param("sid"));
    if (!deps.voice) throw new DiscoveryError("voice_unavailable");
    return c.json(await deps.voice.open(sid, actor.actorId));
  });

  app.post("/sessions/:sid/voice/ready", deps.jsonLimit, async (c) => {
    const actor = await member(c);
    const sid = parse(SessionIdSchema, c.req.param("sid"));
    const request = parse(VoiceReadyRequestSchema, await body(c));
    if (!deps.voice) throw new DiscoveryError("voice_unavailable");
    return c.json({ spoken: await deps.voice.ready(sid, actor.actorId, request.voiceSessionId) });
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
    return c.json(await deps.sessions.share(sid, actor.actorId, request.baseRevision, { showName: request.showName, keepAudio: request.keepAudio }));
  });

  app.delete("/sessions/:sid", deps.jsonLimit, async (c) => {
    const actor = await member(c);
    const sid = parse(SessionIdSchema, c.req.param("sid"));
    parse(DeleteSessionRequestSchema, await body(c));
    await deps.sessions.deleteEverything(sid, actor.actorId);
    return c.json({ ok: true });
  });
}
