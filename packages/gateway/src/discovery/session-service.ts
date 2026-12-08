import { createHash } from "node:crypto";
import { sql, type Selectable } from "kysely";
import {
  ATTRIBUTION_K,
  CONSENT_POLICY_VERSION,
  SESSION_LIMITS,
  SESSION_TRANSITIONS,
  attributionFor,
  consentCardText,
  orderTopics,
  type ConsentCard,
  type InterviewDraft,
  type MyInterview,
  type RespondentSession,
  type SessionState,
  type SharedTranscript,
  type TranscriptSegment, INTERVIEW_LIMITS, SHARED_TRANSCRIPTS_PAGE, TranscriptCursorSchema, InterviewDraftSchema
} from "@matrix-os/contracts/discovery";
import type { DiscoveryDb, DiscoverySessionsTable, DiscoveryTrx } from "./database.js";
import { DiscoveryError } from "./errors.js";
import { appendDiscoveryEvent } from "./events.js";
import { newDiscoveryId } from "./ids.js";
import { lockDiscoveryProgramme, type InterviewService } from "./interview-service.js";
import { enqueueSessionAnalysis } from "./analysis-service.js";

type SessionRow = Selectable<DiscoverySessionsTable>;

export interface SessionServiceOptions {
  db: DiscoveryDb;
  interviews: InterviewService;
  now?: () => Date;
  audioRetentionDays?: number;
}

export interface ScriptQuestion {
  topicId: string;
  text: string;
}

/**
 * Who answers: a member's actor id, or `participant:<dpt_…>` for someone who came
 * in through a public link (identified by the platform relay, never by name).
 */
export const PARTICIPANT_KEY_PREFIX = "participant:";
export function participantKey(participantId: string): string {
  return `${PARTICIPANT_KEY_PREFIX}${participantId}`;
}
function participantIdOf(key: string): string | null {
  return key.startsWith(PARTICIPANT_KEY_PREFIX) ? key.slice(PARTICIPANT_KEY_PREFIX.length) : null;
}

/** Text-mode interviewer script: required topics first, each topic's questions or one open prompt. */
export function interviewScript(draft: InterviewDraft): ScriptQuestion[] {
  return orderTopics(draft.topics).flatMap((topic) =>
    (topic.questions.length ? topic.questions : [`Tell me how ${topic.title.toLowerCase()} works today, step by step.`]).map((text) => ({ topicId: topic.id, text })),
  );
}

export function greeting(draft: InterviewDraft): string {
  const about = draft.title.trim() ? ` about ${draft.title.trim().replace(/[.]$/, "").toLowerCase()}` : "";
  return `Hi, I'm ${draft.interviewer.name}. I'll ask a few questions${about}. Answer in your own words. You review everything before anything is shared.`;
}

export const CLOSING = "Thank you, that's everything I wanted to ask. Read through your answers, change anything you like, then decide what to share.";

/** Said instead of CLOSING when the time limit ends the interview: the message that arrived late is not kept. */
export const CLOSING_TIME_UP = "We've reached the time limit, so I've stopped here. Your last message arrived after the limit and was not saved. Read through your answers, change anything you like, then decide what to share.";

/** Who is starting or declining. `allowCreate` lets a person without an invitation enrol themselves. */
export interface SessionActor {
  actorId: string;
  displayName: string;
}

/** States a write may start from to reach `to` (from the one transition table). */
export function sourcesFor(to: SessionState): SessionState[] {
  return (Object.keys(SESSION_TRANSITIONS) as SessionState[]).filter((from) => SESSION_TRANSITIONS[from].includes(to));
}

const iso = (value: Date | string) => new Date(value).toISOString();
const isoOrNull = (value: Date | string | null) => (value ? iso(value) : null);
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");


/**
 * Interview sessions in Matrix (R5 member path, R7, R8 text mode, R10). One
 * writer per session: every change is `UPDATE … WHERE revision = :base AND
 * state IN (allowed sources)`. Nothing is readable by the programme until Share.
 */
interface SharedParticipant { id: string; role_label: string; team_label: string }

/**
 * R12 counts for one role/team. `self` previews this person as if they had shared:
 * they are added once, and only when they are not already among the shared participants.
 */
export function populationFor(shared: readonly SharedParticipant[], role: string, team: string, self: string | null) {
  const extra = self && !shared.some((p) => p.id === self) ? 1 : 0;
  return {
    sameRoleInTeam: shared.filter((r) => r.role_label === role && r.team_label === team).length + extra,
    inTeam: shared.filter((r) => r.team_label === team).length + extra,
  };
}

/** Progress the organiser sees next to a name: a stage, never a time or a duration (those would match a transcript). */
const PROGRESS = { started: "Started", answering: "Answering", paused: "Paused", reviewing: "Finished · reviewing", done: "Done" } as const;

export class SessionService {
  private readonly now: () => Date;
  constructor(private readonly options: SessionServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** The consent card for a draft, with the hash an agreement must send back and the record stores. */
  private card(draft: InterviewDraft): ConsentCard {
    const text = consentCardText({ interviewer: draft.interviewer.name, maxMinutes: draft.interviewer.maxMinutes, mode: "text", audioRetentionDays: this.options.audioRetentionDays ?? 30 });
    return { policyVersion: CONSENT_POLICY_VERSION, text, cardHash: sha256(text) };
  }

  private async participantFor(programmeId: string, actorId: string) {
    const participantId = participantIdOf(actorId);
    return this.options.db.selectFrom("discovery_participants").selectAll().where("programme_id", "=", programmeId)
      .where(participantId ? "id" : "actor_id", "=", participantId ?? actorId).executeTakeFirst();
  }

  async mine(programmeId: string, interviewId: string, actorId: string): Promise<MyInterview> {
    const interview = await this.options.interviews.get(programmeId, interviewId);
    const participant = await this.participantFor(programmeId, actorId);
    const invitation = participant
      ? await this.options.db.selectFrom("discovery_invitations").selectAll().where("interview_id", "=", interviewId).where("participant_id", "=", participant.id).executeTakeFirst()
      : undefined;
    const session = invitation
      ? await this.options.db.selectFrom("discovery_interview_sessions").selectAll().where("invitation_id", "=", invitation.id).where("state", "!=", "deleted").executeTakeFirst()
      : undefined;
    return {
      interviewId,
      interviewTitle: interview.draft.title,
      interviewer: interview.draft.interviewer.name,
      invited: Boolean(invitation),
      declined: invitation?.status === "declined",
      session: session ? await this.respondentView(session) : null,
      consentCard: this.card(interview.draft),
    };
  }

  /**
   * "I agree, start": the consent row, the session and Tully's first lines commit together.
   * The person must already be invited unless `allowCreate` is set (an admin starting their own
   * interview; a public-link participant later). `cardHash` is the card they agreed to: if the
   * card under the lock differs, nothing is recorded and they get the current card (409).
   */
  async start(programmeId: string, interviewId: string, actor: SessionActor, consent: { cardHash: string }, options: { allowCreate?: boolean } = {}): Promise<RespondentSession> {
    await this.options.interviews.get(programmeId, interviewId);
    const at = this.now();
    const sessionId = await this.options.db.transaction().execute(async (trx) => {
      await lockDiscoveryProgramme(trx, programmeId);
      // Status and questions are read under the interview lock: an archive or an edit that
      // commits first wins, and once this session exists the questions are frozen (update guard).
      const locked = await sql<{ status: string; draft: unknown }>`SELECT status, draft FROM discovery_interviews WHERE id = ${interviewId} FOR UPDATE`.execute(trx);
      const lockedRow = locked.rows[0];
      if (lockedRow?.status !== "published") throw new DiscoveryError("invalid_request");
      const draft = InterviewDraftSchema.parse(typeof lockedRow.draft === "string" ? JSON.parse(lockedRow.draft) : lockedRow.draft);
      const script = interviewScript(draft);
      if (!script.length) throw new DiscoveryError("invalid_request");
      const { participantId, invitationId } = await this.invitationFor(trx, programmeId, interviewId, actor, at, options.allowCreate === true);
      // One live session per invitation: a repeated start returns it; consent was recorded when it began.
      const live = await trx.selectFrom("discovery_interview_sessions").select("id").where("invitation_id", "=", invitationId).where("state", "<>", "deleted").executeTakeFirst();
      if (live) return live.id;
      // The interview lock is held, so this is the card that stays in force until we commit.
      const card = this.card(draft);
      if (consent.cardHash !== card.cardHash) throw new DiscoveryError("revision_conflict", { current: card });
      const inserted = await trx.insertInto("discovery_interview_sessions").values({
        id: newDiscoveryId("session"), programme_id: programmeId, interview_id: interviewId, invitation_id: invitationId, participant_id: participantId,
        state: "active", mode: "text", question_index: 0, revision: 1, show_name: false, keep_audio: false,
        started_at: at, last_active_at: at, ended_at: null, shared_at: null, resume_expires_at: null, created_at: at, updated_at: at,
      }).onConflict((oc) => oc.column("invitation_id").where("state", "<>", "deleted").doNothing()).returning("id").executeTakeFirst();
      if (!inserted) {
        const existing = await trx.selectFrom("discovery_interview_sessions").select("id").where("invitation_id", "=", invitationId).where("state", "<>", "deleted").executeTakeFirstOrThrow();
        return existing.id;
      }
      const id = inserted.id;
      await trx.insertInto("discovery_consents").values({ programme_id: programmeId, participant_id: participantId, subject: interviewId, decision: "agreed", policy_version: CONSENT_POLICY_VERSION, text_sha256: card.cardHash, channel: "matrix", at }).execute();
      await trx.insertInto("discovery_transcript_segments").values([
        { session_id: id, seq: 1, speaker: "interviewer", text: greeting(draft), topic_id: null, edited: false, at },
        { session_id: id, seq: 2, speaker: "interviewer", text: script[0]!.text, topic_id: script[0]!.topicId, edited: false, at },
      ]).execute();
      await trx.updateTable("discovery_invitations").set({ status: "in_progress", progress: PROGRESS.started, updated_at: at }).where("id", "=", invitationId).where("status", "in", ["invited", "in_progress", "abandoned", "declined", "expired"]).execute();
      await appendDiscoveryEvent(trx, programmeId, "session.state", { sessionId: id, interviewId, state: "active", revision: 1 }, at);
      return id;
    });
    return this.get(sessionId, actor.actorId);
  }

  /**
   * The person's invitation to this interview. Callers hold the programme lock.
   * - A public-link respondent (`participant:<id>`) was created by the link's email check; the
   *   link is their invitation, so one is created on first use (within the programme cap).
   * - A member needs an existing invitation; without one they are refused (403) and nothing is
   *   written, unless `allowCreate` (an admin's own interview) lets them enrol themselves.
   */
  private async invitationFor(trx: DiscoveryTrx, programmeId: string, interviewId: string, actor: SessionActor, at: Date, allowCreate: boolean) {
    const publicParticipant = participantIdOf(actor.actorId);
    if (publicParticipant) {
      const existing = await trx.selectFrom("discovery_participants").select("id").where("programme_id", "=", programmeId).where("id", "=", publicParticipant).executeTakeFirst();
      if (!existing) throw new DiscoveryError("not_found");
      return this.ensureInvitationRow(trx, programmeId, interviewId, existing.id, at);
    }
    const invited = await trx
      .selectFrom("discovery_invitations as i")
      .innerJoin("discovery_participants as p", "p.id", "i.participant_id")
      .select(["i.id", "i.participant_id"])
      .where("i.interview_id", "=", interviewId)
      .where("p.programme_id", "=", programmeId)
      .where("p.actor_id", "=", actor.actorId)
      .executeTakeFirst();
    if (invited) return { participantId: invited.participant_id, invitationId: invited.id };
    if (!allowCreate) throw new DiscoveryError("forbidden");
    await trx
      .insertInto("discovery_participants")
      .values({ id: newDiscoveryId("participant"), programme_id: programmeId, kind: "member", actor_id: actor.actorId, email_hmac: null, email_enc: null, display_name: actor.displayName.slice(0, 120) || "Member", role_label: "", team_label: "", labels_revision: 1, created_at: at })
      .onConflict((oc) => oc.columns(["programme_id", "actor_id"]).where("actor_id", "is not", null).doNothing())
      .execute();
    const participant = await trx.selectFrom("discovery_participants").select("id").where("programme_id", "=", programmeId).where("actor_id", "=", actor.actorId).executeTakeFirstOrThrow();
    return this.ensureInvitationRow(trx, programmeId, interviewId, participant.id, at);
  }

  private async ensureInvitationRow(trx: DiscoveryTrx, programmeId: string, interviewId: string, participantId: string, at: Date) {
    const participant = { id: participantId };
    // A new invitation counts against the programme cap (callers hold the programme lock); reusing one does not.
    const existing = await trx.selectFrom("discovery_invitations").select("id").where("interview_id", "=", interviewId).where("participant_id", "=", participant.id).executeTakeFirst();
    if (existing) return { participantId: participant.id, invitationId: existing.id };
    const total = await trx.selectFrom("discovery_invitations").select((eb) => eb.fn.countAll<string>().as("n")).where("programme_id", "=", programmeId).executeTakeFirstOrThrow();
    if (Number(total.n) >= INTERVIEW_LIMITS.invitesPerProgrammeMax) throw new DiscoveryError("discovery_capacity");
    await trx
      .insertInto("discovery_invitations")
      .values({ id: newDiscoveryId("invitation"), programme_id: programmeId, interview_id: interviewId, participant_id: participant.id, status: "invited", progress: null, message: "", remind_count: 0, last_reminded_at: null, invited_at: at, due_at: null, updated_at: at })
      .onConflict((oc) => oc.columns(["interview_id", "participant_id"]).doNothing())
      .execute();
    const invitation = await trx.selectFrom("discovery_invitations").select("id").where("interview_id", "=", interviewId).where("participant_id", "=", participant.id).executeTakeFirstOrThrow();
    return { participantId: participant.id, invitationId: invitation.id };
  }

  /** "Not now" (R7): one consent row, the invitation shows `declined`, and no session content exists. */
  async decline(programmeId: string, interviewId: string, actor: SessionActor): Promise<void> {
    await this.options.interviews.get(programmeId, interviewId);
    const at = this.now();
    await this.options.db.transaction().execute(async (trx) => {
      // Same lock order as start(): a start that commits first makes this decline fail, and vice versa.
      await lockDiscoveryProgramme(trx, programmeId);
      const locked = await sql<{ draft: unknown }>`SELECT draft FROM discovery_interviews WHERE id = ${interviewId} FOR UPDATE`.execute(trx);
      if (!locked.rows[0]) throw new DiscoveryError("not_found");
      const draft = InterviewDraftSchema.parse(typeof locked.rows[0].draft === "string" ? JSON.parse(locked.rows[0].draft) : locked.rows[0].draft);
      // Only an invitation can be declined: nobody enrols just to say no.
      const { participantId, invitationId } = await this.invitationFor(trx, programmeId, interviewId, actor, at, false);
      const live = await trx.selectFrom("discovery_interview_sessions").select("id").where("invitation_id", "=", invitationId).where("state", "not in", ["deleted", "declined"]).executeTakeFirst();
      if (live) throw new DiscoveryError("invalid_request");
      await trx.insertInto("discovery_consents").values({ programme_id: programmeId, participant_id: participantId, subject: interviewId, decision: "declined", policy_version: CONSENT_POLICY_VERSION, text_sha256: this.card(draft).cardHash, channel: "matrix", at }).execute();
      await trx.updateTable("discovery_invitations").set({ status: "declined", progress: null, updated_at: at }).where("id", "=", invitationId).execute();
      await appendDiscoveryEvent(trx, programmeId, "invitation.changed", { interviewId, status: "declined" }, at);
    });
  }

  private async row(sessionId: string, actorId: string): Promise<SessionRow> {
    const row = await this.options.db
      .selectFrom("discovery_interview_sessions as s")
      .innerJoin("discovery_participants as p", "p.id", "s.participant_id")
      .selectAll("s")
      .where("s.id", "=", sessionId)
      .where(participantIdOf(actorId) ? "p.id" : "p.actor_id", "=", participantIdOf(actorId) ?? actorId)
      .executeTakeFirst();
    // Another person's session looks the same as a missing one.
    if (!row || row.state === "deleted") throw new DiscoveryError("not_found");
    return row;
  }

  async get(sessionId: string, actorId: string): Promise<RespondentSession> {
    return this.respondentView(await this.row(sessionId, actorId));
  }

  private async respondentView(row: SessionRow): Promise<RespondentSession> {
    const [interview, segments, participant] = await Promise.all([
      this.options.interviews.get(row.programme_id, row.interview_id),
      this.options.db.selectFrom("discovery_transcript_segments").selectAll().where("session_id", "=", row.id).orderBy("seq", "asc").limit(SESSION_LIMITS.segmentsMax).execute(),
      this.options.db.selectFrom("discovery_participants").selectAll().where("id", "=", row.participant_id).executeTakeFirstOrThrow(),
    ]);
    const script = interviewScript(interview.draft);
    // question_index counts answered questions. A topic is done only when all of its questions
    // were answered: ending early (or at the time limit) leaves the rest pending.
    const answered = Math.min(row.question_index, script.length);
    const live = answered < script.length && ["active", "paused", "consented"].includes(row.state);
    const currentTopic = live ? script[answered]!.topicId : null;
    const unanswered = new Set(script.slice(answered).map((q) => q.topicId));
    const population = populationFor(await this.sharedParticipants(row.programme_id), participant.role_label, participant.team_label, participant.id);
    return {
      id: row.id,
      interviewId: row.interview_id,
      interviewTitle: interview.draft.title,
      interviewer: interview.draft.interviewer.name,
      state: row.state,
      mode: row.mode,
      revision: Number(row.revision),
      topics: orderTopics(interview.draft.topics).map((topic) => ({
        id: topic.id, title: topic.title, required: topic.required,
        state: topic.id === currentTopic ? "current" : unanswered.has(topic.id) ? "pending" : "done",
      })),
      segments: segments.map((s): TranscriptSegment => ({ seq: s.seq, speaker: s.speaker, text: s.text, topicId: s.topic_id, edited: s.edited, at: iso(s.at) })),
      maxMinutes: interview.draft.interviewer.maxMinutes,
      startedAt: isoOrNull(row.started_at),
      endedAt: isoOrNull(row.ended_at),
      hiddenNameLabel: attributionFor({ roleLabel: participant.role_label, teamLabel: participant.team_label, displayName: participant.display_name, showName: false }, population).label,
      displayName: participant.display_name,
    };
  }

  /** Participants with a shared session in the programme (R12's population). */
  private async sharedParticipants(programmeId: string): Promise<SharedParticipant[]> {
    return this.options.db
      .selectFrom("discovery_interview_sessions as s")
      .innerJoin("discovery_participants as p", "p.id", "s.participant_id")
      .select(["p.id", "p.role_label", "p.team_label"])
      .where("s.programme_id", "=", programmeId)
      .where("s.state", "=", "shared")
      .distinct()
      .execute();
  }

  /** Revision-checked single write from the allowed source states; returns the new row or throws 409. */
  private async write(trx: DiscoveryTrx, row: SessionRow, baseRevision: number, to: SessionState | null, patch: Partial<Pick<SessionRow, "question_index" | "ended_at" | "shared_at" | "show_name" | "keep_audio" | "last_active_at">>): Promise<SessionRow> {
    const allowed = to ? sourcesFor(to) : [row.state];
    const at = this.now();
    const updated = await trx
      .updateTable("discovery_interview_sessions")
      .set((eb) => ({ ...patch, ...(to ? { state: to } : {}), revision: eb("revision", "+", 1) as never, updated_at: at }))
      .where("id", "=", row.id)
      .where("revision", "=", String(baseRevision))
      .where("state", "in", allowed)
      .returningAll()
      .executeTakeFirst();
    if (!updated) throw new DiscoveryError("revision_conflict");
    if (to && to !== row.state) await appendDiscoveryEvent(trx, row.programme_id, "session.state", { sessionId: row.id, interviewId: row.interview_id, state: to, revision: Number(updated.revision) }, at);
    return updated;
  }

  private async nextSeq(trx: DiscoveryTrx, sessionId: string): Promise<number> {
    const max = await trx.selectFrom("discovery_transcript_segments").select((eb) => eb.fn.max("seq").as("seq")).where("session_id", "=", sessionId).executeTakeFirst();
    const next = Number(max?.seq ?? 0) + 1;
    if (next > SESSION_LIMITS.segmentsMax) throw new DiscoveryError("payload_too_large");
    return next;
  }

  /**
   * Text answer (R8 "Type instead"): stores the answer and asks the next question, or closes after
   * the last one. Past the hard stop (maxMinutes + grace) the answer is not stored: the session
   * ends instead and the closing line says so.
   */
  async answer(sessionId: string, actorId: string, baseRevision: number, text: string): Promise<RespondentSession> {
    const row = await this.row(sessionId, actorId);
    if (row.state !== "active") throw new DiscoveryError("invalid_request");
    const interview = await this.options.interviews.get(row.programme_id, row.interview_id);
    const script = interviewScript(interview.draft);
    const at = this.now();
    const limitMs = (interview.draft.interviewer.maxMinutes + SESSION_LIMITS.graceMinutes) * 60_000;
    const overTime = row.started_at ? at.getTime() - new Date(row.started_at).getTime() > limitMs : false;
    await this.options.db.transaction().execute(async (trx) => {
      if (overTime) {
        // The deadline comes first: nothing of the late answer is kept and no question counts as answered.
        await this.write(trx, row, baseRevision, "ended", { last_active_at: at, ended_at: at });
        const closingSeq = await this.nextSeq(trx, sessionId);
        await trx.insertInto("discovery_transcript_segments").values({ session_id: sessionId, seq: closingSeq, speaker: "interviewer", text: CLOSING_TIME_UP, topic_id: null, edited: false, at }).execute();
        await trx.updateTable("discovery_invitations").set({ progress: PROGRESS.reviewing, updated_at: at }).where("id", "=", row.invitation_id).execute();
        return;
      }
      const nextIndex = row.question_index + 1;
      const done = nextIndex >= script.length;
      await this.write(trx, row, baseRevision, done ? "ended" : null, { question_index: Math.min(nextIndex, script.length), last_active_at: at, ...(done ? { ended_at: at } : {}) });
      let seq = await this.nextSeq(trx, sessionId);
      await trx.insertInto("discovery_transcript_segments").values({ session_id: sessionId, seq, speaker: "respondent", text, topic_id: script[row.question_index]?.topicId ?? null, edited: false, at }).execute();
      seq += 1;
      if (seq <= SESSION_LIMITS.segmentsMax) {
        const next = done ? { text: CLOSING, topicId: null } : { text: script[nextIndex]!.text, topicId: script[nextIndex]!.topicId };
        await trx.insertInto("discovery_transcript_segments").values({ session_id: sessionId, seq, speaker: "interviewer", text: next.text, topic_id: next.topicId, edited: false, at }).execute();
      }
      await trx.updateTable("discovery_invitations").set({ progress: done ? PROGRESS.reviewing : PROGRESS.answering, updated_at: at }).where("id", "=", row.invitation_id).execute();
    });
    return this.get(sessionId, actorId);
  }

  async control(sessionId: string, actorId: string, baseRevision: number, action: "pause" | "resume" | "end"): Promise<RespondentSession> {
    const row = await this.row(sessionId, actorId);
    const at = this.now();
    const to: SessionState = action === "pause" ? "paused" : action === "resume" ? "active" : "ended";
    await this.options.db.transaction().execute(async (trx) => {
      await this.write(trx, row, baseRevision, to, { last_active_at: at, ...(to === "ended" ? { ended_at: at } : {}) });
      const progress = to === "paused" ? PROGRESS.paused : to === "ended" ? PROGRESS.reviewing : PROGRESS.answering;
      if (to === "ended") {
        const seq = await this.nextSeq(trx, sessionId);
        await trx.insertInto("discovery_transcript_segments").values({ session_id: sessionId, seq, speaker: "interviewer", text: CLOSING, topic_id: null, edited: false, at }).execute();
      }
      await trx.updateTable("discovery_invitations").set({ progress, updated_at: at }).where("id", "=", row.invitation_id).execute();
    });
    return this.get(sessionId, actorId);
  }

  /** Review (R10): respondent lines are editable after the interview ends and before Share; marked "Edited". */
  async editSegment(sessionId: string, actorId: string, seq: number, baseRevision: number, text: string): Promise<RespondentSession> {
    const row = await this.row(sessionId, actorId);
    if (row.state !== "ended") throw new DiscoveryError("invalid_request");
    await this.options.db.transaction().execute(async (trx) => {
      await this.write(trx, row, baseRevision, null, { last_active_at: this.now() });
      const updated = await trx.updateTable("discovery_transcript_segments").set({ text, edited: true }).where("session_id", "=", sessionId).where("seq", "=", seq).where("speaker", "=", "respondent").returning("seq").executeTakeFirst();
      if (!updated) throw new DiscoveryError("not_found");
    });
    return this.get(sessionId, actorId);
  }

  /** Share (R10): visibility, the person's choices and the invitation's `done` commit in one transaction. */
  async share(sessionId: string, actorId: string, baseRevision: number, choices: { showName: boolean; keepAudio: boolean }): Promise<RespondentSession> {
    const row = await this.row(sessionId, actorId);
    const at = this.now();
    await this.options.db.transaction().execute(async (trx) => {
      const updated = await this.write(trx, row, baseRevision, "shared", { shared_at: at, show_name: choices.showName, keep_audio: choices.keepAudio });
      await trx.updateTable("discovery_invitations").set({ status: "done", progress: PROGRESS.done, updated_at: at }).where("id", "=", row.invitation_id).execute();
      await appendDiscoveryEvent(trx, row.programme_id, "session.shared", { sessionId, interviewId: row.interview_id, revision: Number(updated.revision) }, at);
      await enqueueSessionAnalysis(trx, row.programme_id, sessionId, at);
    });
    return this.get(sessionId, actorId);
  }

  /** Delete everything (R10): not undoable; the typed confirmation is checked at the route. */
  async deleteEverything(sessionId: string, actorId: string): Promise<void> {
    const row = await this.row(sessionId, actorId);
    if (!sourcesFor("deleted").includes(row.state)) throw new DiscoveryError("invalid_request");
    const at = this.now();
    await this.options.db.transaction().execute(async (trx) => {
      // Claim the session first (row lock + state change), then remove its content: an answer
      // racing this delete either commits before the lock or finds the session deleted.
      const updated = await trx
        .updateTable("discovery_interview_sessions")
        .set((eb) => ({ state: "deleted", revision: eb("revision", "+", 1) as never, updated_at: at }))
        .where("id", "=", sessionId)
        .where("state", "in", sourcesFor("deleted"))
        .returning("revision")
        .executeTakeFirst();
      if (!updated) throw new DiscoveryError("revision_conflict");
      await trx.deleteFrom("discovery_transcript_segments").where("session_id", "=", sessionId).execute();
      await trx.updateTable("discovery_invitations").set({ status: "invited", progress: null, updated_at: at }).where("id", "=", row.invitation_id).execute();
      await appendDiscoveryEvent(trx, row.programme_id, "session.state", { sessionId, interviewId: row.interview_id, state: "deleted", revision: Number(updated.revision) }, at);
    });
  }

  /** What the programme can read: shared sessions only, labelled by R12 attribution. */
  /**
   * Expiry (R9/R39): an unshared session idle for SESSION_LIMITS.unsharedIdleDays, or an
   * abandoned one past its resume window, loses its content. The state moves along the
   * transition table (active goes through abandoned) and the invitation shows `expired`.
   * Bounded per call; the hourly sweep calls it again for the rest.
   */
  async sweepExpired(now: Date = this.now(), batch = 200): Promise<number> {
    const idleCutoff = new Date(now.getTime() - SESSION_LIMITS.unsharedIdleDays * 86_400_000);
    const rows = await this.options.db.selectFrom("discovery_interview_sessions")
      .select(["id", "programme_id", "interview_id", "invitation_id", "state"])
      .where((eb) => eb.or([
        eb.and([eb("state", "in", ["consented", "active", "paused", "ended", "failed"]), eb("last_active_at", "<", idleCutoff)]),
        eb.and([eb("state", "=", "abandoned"), eb.or([eb("resume_expires_at", "<", now), eb.and([eb("resume_expires_at", "is", null), eb("last_active_at", "<", idleCutoff)])])]),
      ]))
      .limit(batch).execute();
    let expired = 0;
    for (const row of rows) {
      const done = await this.options.db.transaction().execute(async (trx) => {
        // Re-check expiry under the row lock: a resume or answer that committed since the scan keeps the session.
        const fresh = await sql<{ state: string; last_active_at: Date | string; resume_expires_at: Date | string | null }>`SELECT state, last_active_at, resume_expires_at FROM discovery_interview_sessions WHERE id = ${row.id} FOR UPDATE`.execute(trx);
        const current = fresh.rows[0];
        if (!current || current.state !== row.state) return false;
        const idle = new Date(current.last_active_at) < idleCutoff;
        const resumeOver = current.resume_expires_at ? new Date(current.resume_expires_at) < now : idle;
        if (current.state === "abandoned" ? !resumeOver : !idle) return false;
        if (row.state === "active") {
          const moved = await trx.updateTable("discovery_interview_sessions").set({ state: "abandoned", updated_at: now }).where("id", "=", row.id).where("state", "=", "active").returning("id").executeTakeFirst();
          if (!moved) return false;
        }
        const updated = await trx.updateTable("discovery_interview_sessions")
          .set((eb) => ({ state: "deleted", revision: eb("revision", "+", 1) as never, updated_at: now }))
          .where("id", "=", row.id).where("state", "in", sourcesFor("deleted"))
          .returning("revision").executeTakeFirst();
        if (!updated) return false;
        await trx.deleteFrom("discovery_transcript_segments").where("session_id", "=", row.id).execute();
        await trx.updateTable("discovery_invitations").set({ status: "expired", progress: null, updated_at: now }).where("id", "=", row.invitation_id).where("status", "<>", "done").execute();
        await appendDiscoveryEvent(trx, row.programme_id, "session.state", { sessionId: row.id, interviewId: row.interview_id, state: "deleted", revision: Number(updated.revision) }, now);
        return true;
      });
      if (done) expired += 1;
    }
    return expired;
  }

  /**
   * Newest first, one page at a time. The cursor is the id of the last session returned (its
   * share time is looked up here, so the exact time never leaves the server).
   */
  async sharedTranscripts(programmeId: string, interviewId: string, cursor: string | null = null, pageSize: number = SHARED_TRANSCRIPTS_PAGE): Promise<{ items: SharedTranscript[]; nextCursor: string | null }> {
    let after: { at: Date; id: string } | null = null;
    if (cursor) {
      const id = TranscriptCursorSchema.parse(cursor);
      const last = await this.options.db.selectFrom("discovery_interview_sessions").select("shared_at")
        .where("id", "=", id).where("interview_id", "=", interviewId).where("programme_id", "=", programmeId).where("state", "=", "shared").executeTakeFirst();
      if (!last?.shared_at) throw new DiscoveryError("invalid_request");
      after = { at: new Date(last.shared_at), id };
    }
    let query = this.options.db
      .selectFrom("discovery_interview_sessions as s")
      .innerJoin("discovery_participants as p", "p.id", "s.participant_id")
      .select(["s.id", "s.shared_at", "s.show_name", "p.display_name", "p.role_label", "p.team_label"])
      .where("s.interview_id", "=", interviewId)
      .where("s.programme_id", "=", programmeId)
      .where("s.state", "=", "shared");
    if (after) query = query.where((eb) => eb.or([eb("s.shared_at", "<", after.at), eb.and([eb("s.shared_at", "=", after.at), eb("s.id", "<", after.id)])]));
    const page = await query.orderBy("s.shared_at", "desc").orderBy("s.id", "desc").limit(pageSize + 1).execute();
    const rows = page.slice(0, pageSize);
    const last = rows.at(-1);
    const nextCursor = page.length > pageSize && last ? last.id : null;
    if (!rows.length) return { items: [], nextCursor: null };
    const [segments, shared] = await Promise.all([
      this.options.db.selectFrom("discovery_transcript_segments").selectAll().where("session_id", "in", rows.map((r) => r.id)).orderBy("seq", "asc").execute(),
      this.sharedParticipants(programmeId),
    ]);
    const bySession = new Map<string, typeof segments>();
    for (const s of segments) bySession.set(s.session_id, [...(bySession.get(s.session_id) ?? []), s]);
    const out: SharedTranscript[] = [];
    for (const row of rows) {
      const population = populationFor(shared, row.role_label, row.team_label, null);
      out.push({
        sessionId: row.id,
        attribution: attributionFor({ roleLabel: row.role_label, teamLabel: row.team_label, displayName: row.display_name, showName: row.show_name }, population).label,
        sharedOn: iso(row.shared_at!).slice(0, 10),
        segments: (bySession.get(row.id) ?? []).map((s) => ({ seq: s.seq, speaker: s.speaker, text: s.text, topicId: s.topic_id })),
      });
    }
    return { items: out, nextCursor };
  }
}

export { ATTRIBUTION_K };
