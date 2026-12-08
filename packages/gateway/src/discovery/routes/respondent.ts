import { createHmac, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  AnswerRequestSchema,
  DELETE_CONFIRMATION,
  EditSegmentRequestSchema,
  InterviewIdSchema,
  ParticipantIdSchema,
  ProgrammeIdSchema,
  SessionIdSchema,
  ShareRequestSchema,
} from "@matrix-os/contracts/discovery";
import type { DiscoveryDb } from "../database.js";
import { DiscoveryError } from "../errors.js";
import type { DiscoveryHostKey } from "../host-key.js";
import { newDiscoveryId } from "../ids.js";
import type { InterviewService } from "../interview-service.js";
import { participantKey, type SessionService } from "../session-service.js";
import type { PrivacyService } from "../privacy-service.js";
import { discoveryErrorResponse } from "./programmes.js";

export const RESPONDENT_RELAY_PATH = "/api/internal/discovery/respondent";
export const RELAY_SKEW_MS = 30_000;
const JTI_CAP = 10_000;

const Base = { jti: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/), programmeId: ProgrammeIdSchema, interviewId: InterviewIdSchema };
const Who = { ...Base, participantId: ParticipantIdSchema };

/** Everything the platform relay may ask for. The respondent never chooses ids it was not given. */
export const RespondentRelaySchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("identify"), ...Base, email: z.string().trim().toLowerCase().max(254).pipe(z.email()) }),
  z.strictObject({ action: z.literal("mine"), ...Who }),
  z.strictObject({ action: z.literal("start"), ...Who, cardHash: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ action: z.literal("decline"), ...Who, cardHash: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ action: z.literal("get"), ...Who, sessionId: SessionIdSchema }),
  z.strictObject({ action: z.literal("answer"), ...Who, sessionId: SessionIdSchema, baseRevision: AnswerRequestSchema.shape.baseRevision, text: AnswerRequestSchema.shape.text }),
  z.strictObject({ action: z.literal("control"), ...Who, sessionId: SessionIdSchema, baseRevision: z.number().int().positive(), control: z.enum(["pause", "resume", "end"]) }),
  z.strictObject({ action: z.literal("edit"), ...Who, sessionId: SessionIdSchema, seq: z.number().int().min(1).max(2000), baseRevision: EditSegmentRequestSchema.shape.baseRevision, text: EditSegmentRequestSchema.shape.text }),
  z.strictObject({ action: z.literal("share"), ...Who, sessionId: SessionIdSchema, baseRevision: ShareRequestSchema.shape.baseRevision, showName: z.boolean(), keepAudio: z.boolean() }),
  z.strictObject({ action: z.literal("delete"), ...Who, sessionId: SessionIdSchema, confirm: z.literal(DELETE_CONFIRMATION) }),
  z.strictObject({ action: z.literal("nameRequests"), ...Who }),
  z.strictObject({ action: z.literal("decideName"), ...Who, requestId: z.string().regex(/^dnr_[a-z2-7]{26}$/), decision: z.enum(["revealed", "declined"]) }),
  z.strictObject({ action: z.literal("withdraw"), ...Who, confirm: z.literal(DELETE_CONFIRMATION) }),
]);
export type RespondentRelayRequest = z.infer<typeof RespondentRelaySchema>;

export const RELAY_KEY_PURPOSE = "matrix-discovery-relay-v1";

/** A purpose-bound key, so a relay signature cannot be replayed into any other use of the runtime token. */
export function relayKey(runtimeToken: string): Buffer {
  return createHmac("sha256", runtimeToken).update(RELAY_KEY_PURPOSE).digest();
}

export function signRelayBody(runtimeToken: string, timestamp: string, body: string): string {
  return createHmac("sha256", relayKey(runtimeToken)).update(`${timestamp}.${body}`).digest("hex");
}

export function verifyRelaySignature(secret: string | undefined, timestamp: string | undefined, signature: string | undefined, body: string, now: number): boolean {
  if (!secret || !timestamp || !/^\d{13}$/.test(timestamp) || !signature || !/^[a-f0-9]{64}$/.test(signature)) return false;
  if (Math.abs(now - Number(timestamp)) > RELAY_SKEW_MS) return false;
  return timingSafeEqual(Buffer.from(signRelayBody(secret, timestamp, body), "hex"), Buffer.from(signature, "hex"));
}

/** Single-use relay ids within the skew window; bounded, oldest evicted first. */
export function createJtiGuard(cap = JTI_CAP) {
  const seen = new Map<string, number>();
  return {
    claim(jti: string, now: number): boolean {
      for (const [key, at] of seen) {
        if (now - at <= RELAY_SKEW_MS * 2 && seen.size < cap) break;
        seen.delete(key);
      }
      if (seen.has(jti)) return false;
      seen.set(jti, now);
      return true;
    },
    get size() { return seen.size; },
  };
}

export interface RespondentRelayDeps {
  db: DiscoveryDb;
  sessions: SessionService;
  interviews: InterviewService;
  hostKey: () => Promise<DiscoveryHostKey>;
  privacy?: PrivacyService;
  /** The machine's runtime token (`MATRIX_SYNC_RUNTIME_TOKEN`); the platform signs with the same derived secret. */
  secret: string | undefined;
  now?: () => number;
  warn?: (event: string, error: unknown) => void;
}

/**
 * The host side of a public interview link (spec 2790 A3). Only the platform
 * relay reaches it: the body is HMAC-signed with this machine's runtime token,
 * fresh within 30 s and single-use. Email arrives only on `identify`, is stored
 * as the host HMAC plus ciphertext, and never leaves this computer again.
 */
export function createRespondentRelayRoutes(deps: RespondentRelayDeps): Hono {
  const app = new Hono();
  const now = deps.now ?? Date.now;
  const jtis = createJtiGuard();
  const warn = deps.warn ?? ((event: string, error: unknown) => console.warn(`[discovery] ${event}`, error instanceof Error ? error.name : "UnknownError"));
  app.onError((error, c) => discoveryErrorResponse(c, error, warn));

  app.post(RESPONDENT_RELAY_PATH, bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) }), async (c) => {
    const raw = await c.req.text();
    if (!verifyRelaySignature(deps.secret, c.req.header("x-matrix-discovery-timestamp"), c.req.header("x-matrix-discovery-signature"), raw, now())) {
      return c.json({ error: "unauthorized" }, 401);
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch (error: unknown) {
      if (error instanceof SyntaxError) throw new DiscoveryError("invalid_request");
      throw error;
    }
    const parsed = RespondentRelaySchema.safeParse(parsedJson);
    if (!parsed.success) throw new DiscoveryError("invalid_request");
    const body = parsed.data;
    if (!jtis.claim(body.jti, now())) return c.json({ error: "unauthorized" }, 401);
    const interview = await deps.interviews.get(body.programmeId, body.interviewId);
    if (interview.status !== "published") throw new DiscoveryError("discovery_link_expired");

    if (body.action === "identify") {
      const key = await deps.hostKey();
      const hmac = key.emailHmac(body.email);
      const existing = await deps.db.selectFrom("discovery_participants").select("id").where("programme_id", "=", body.programmeId).where("email_hmac", "=", hmac).executeTakeFirst();
      if (existing) return c.json({ participantId: existing.id, invited: true });
      // Someone not invited by email may join only when the interview allows a public link.
      if (!interview.draft.audience.publicLink) throw new DiscoveryError("forbidden");
      const id = newDiscoveryId("participant");
      await deps.db.insertInto("discovery_participants").values({
        id, programme_id: body.programmeId, kind: "external", actor_id: null, email_hmac: hmac, email_enc: key.encrypt(body.email),
        display_name: body.email.split("@")[0]!.slice(0, 120) || "Guest", role_label: "", team_label: "", labels_revision: 1, created_at: new Date(now()),
      }).onConflict((oc) => oc.columns(["programme_id", "email_hmac"]).where("email_hmac", "is not", null).doNothing()).execute();
      const row = await deps.db.selectFrom("discovery_participants").select("id").where("programme_id", "=", body.programmeId).where("email_hmac", "=", hmac).executeTakeFirstOrThrow();
      return c.json({ participantId: row.id, invited: false });
    }

    const who = participantKey(body.participantId);
    const person = { actorId: who, displayName: "Guest" };
    switch (body.action) {
      case "mine": return c.json(await deps.sessions.mine(body.programmeId, body.interviewId, who));
      case "start": return c.json(await deps.sessions.start(body.programmeId, body.interviewId, person, { cardHash: body.cardHash }), 201);
      case "decline": await deps.sessions.decline(body.programmeId, body.interviewId, person, body.cardHash); return c.json({ ok: true });
      case "get": return c.json(await deps.sessions.get(body.sessionId, who));
      case "answer": return c.json(await deps.sessions.answer(body.sessionId, who, body.baseRevision, body.text));
      case "control": return c.json(await deps.sessions.control(body.sessionId, who, body.baseRevision, body.control));
      case "edit": return c.json(await deps.sessions.editSegment(body.sessionId, who, body.seq, body.baseRevision, body.text));
      case "share": return c.json(await deps.sessions.share(body.sessionId, who, body.baseRevision, { showName: body.showName, keepAudio: body.keepAudio }));
      case "delete": await deps.sessions.deleteEverything(body.sessionId, who); return c.json({ ok: true });
      case "nameRequests": if (!deps.privacy) throw new DiscoveryError("unavailable"); return c.json({ items: await deps.privacy.myNameRequests(who) });
      case "decideName": if (!deps.privacy) throw new DiscoveryError("unavailable"); await deps.privacy.decideName(who, body.requestId, body.decision); return c.json({ ok: true });
      case "withdraw": if (!deps.privacy) throw new DiscoveryError("unavailable"); await deps.privacy.withdraw(body.programmeId, who, "public_link"); return c.json({ ok: true });
      default: {
        const exhaustive: never = body;
        return exhaustive;
      }
    }
  });
  return app;
}
