import { createHash } from "node:crypto";
import { sql, type Selectable } from "kysely";
import {
  ATTRIBUTION_K,
  CONSENT_POLICY_VERSION,
  INVITATION_REVIEW_PROGRESS,
  SESSION_LIMITS,
  SESSION_TRANSITIONS,
  attributionFor,
  consentCardText,
  orderTopics,
  shareConsentText,
  type ConsentCard,
  type InterviewDraft,
  type MyInterview,
  type RespondentSession,
  type SessionState,
  type SharedTranscriptList,
  type TranscriptSegment, INTERVIEW_LIMITS, InterviewDraftSchema
} from "@matrix-os/contracts/discovery";
import type { DiscoveryDb, DiscoverySessionsTable, DiscoveryTrx } from "./database.js";
import { DiscoveryError } from "./errors.js";
import { appendDiscoveryEvent } from "./events.js";
import { newDiscoveryId } from "./ids.js";
import { lockDiscoveryProgramme, type InterviewService } from "./interview-service.js";
import { currentOrganisers, listReleasedTranscripts, populationFor, publishSharedTranscripts, type CohortEligibility, type OrganiserLookup } from "./session-publication.js";

type SessionRow = Selectable<DiscoverySessionsTable>;

export interface SessionServiceOptions {
  db: DiscoveryDb;
  interviews: InterviewService;
  now?: () => Date;
  audioRetentionDays?: number;
  /** Who holds the admin role today. Asked for every cohort candidate and member, never cached on a session. */
  isOrganiser?: OrganiserLookup;
}

export interface ScriptQuestion {
  topicId: string;
  text: string;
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
const CLOSING_CONTROL_TIME_UP = "We've reached the time limit, so I've stopped here. Read through your answers, change anything you like, then decide what to share.";

/** Who is starting or declining. `allowCreate` lets a person without an invitation enrol themselves. */
export interface SessionActor {
  actorId: string;
  displayName: string;
  /** An admin's own response never counts towards an anonymous cohort (see session-publication.ts). */
  role?: "admin" | "member";
}

/** States a write may start from to reach `to` (from the one transition table). */
export function sourcesFor(to: SessionState): SessionState[] {
  return (Object.keys(SESSION_TRANSITIONS) as SessionState[]).filter((from) => SESSION_TRANSITIONS[from].includes(to));
}

const iso = (value: Date | string) => new Date(value).toISOString();
const isoOrNull = (value: Date | string | null) => (value ? iso(value) : null);
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const parseDraft = (value: unknown) => InterviewDraftSchema.parse(typeof value === "string" ? JSON.parse(value) : value);

function reachedDeadline(row: SessionRow, at: Date): boolean {
  const limitMs = (row.max_minutes + SESSION_LIMITS.graceMinutes) * 60_000;
  return row.started_at !== null && at.getTime() >= new Date(row.started_at).getTime() + limitMs;
}


/** Progress the organiser sees next to a name: a stage, never a time or a duration (those would match a transcript). */
const PROGRESS = { started: "Started", answering: "Answering", paused: "Paused", reviewing: INVITATION_REVIEW_PROGRESS } as const;

/**
 * Interview sessions in Matrix. Respondent writes check the base revision and
 * allowed source state. The programme sees transcripts once they are released.
 */
export class SessionService {
  private readonly now: () => Date;
  constructor(private readonly options: SessionServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /**
   * What an organiser may learn about a completion (spec 2790 R10, R12). Completion is stored at
   * Share (`completed_at`), apart from release, and is shown under this rule:
   *
   * 1. Named roster. A row changes at Share only for someone who shares with their name: it
   *    reads Done at once, like their transcript. A hidden-name sharer's row never changes
   *    because of Share. It keeps the review stage it had before, with the same reminder
   *    answer, so no named row tells when, or whether, that person pressed Share.
   * 2. Totals (Home's interview count, the transcript aggregate). A hidden-name completion is
   *    counted only as part of a group: at least ATTRIBUTION_K uncounted hidden-name completions
   *    in one interview whose authors do not organise the programme, all from before the current
   *    UTC day. The whole group is counted in one step, so a total never moves by fewer than
   *    ATTRIBUTION_K and a step dates nobody's Share closer than the group's span of days.
   *    An organiser's own completion joins a group but never makes one.
   * 3. Team rows. A team shows its named completions plus its counted hidden-name ones rounded
   *    down to a multiple of ATTRIBUTION_K (InterviewService.coverage), so a small team's row
   *    never singles out one colleague.
   * 4. A group is not a transcript cohort and writes nothing a cohort release reads.
   *
   * Accepted residual: an unshared review expires after SESSION_LIMITS.unsharedIdleDays, so a
   * row still in review after that implies a Share within that window, with no day.
   *
   * The hourly sweep calls this. Groups that are ready are selected before the limit, in a
   * fixed order, so interviews still short of a group cannot crowd them out. Each counted
   * group appends one day-stamped event so an open Home refreshes.
   */
  async discloseCompletions(now: Date = this.now(), batch = 200): Promise<number> {
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const uncounted = (db: DiscoveryDb | DiscoveryTrx) => db.selectFrom("discovery_invitations as i")
      .innerJoin("discovery_interview_sessions as s", (join) => join.onRef("s.invitation_id", "=", "i.id").on("s.state", "=", "shared"))
      .where("i.completed_at", "<", dayStart).where("i.status", "<>", "done").where("i.completion_counted_at", "is", null);
    const due = await uncounted(this.options.db)
      .select(["i.programme_id", "i.interview_id"])
      .groupBy(["i.programme_id", "i.interview_id"])
      .having((eb) => eb(eb.fn.count<number>("i.id").filterWhere("s.organiser", "=", false), ">=", ATTRIBUTION_K))
      .orderBy("i.programme_id", "asc").orderBy("i.interview_id", "asc")
      .limit(batch).execute();
    let counted = 0;
    let failure: unknown;
    for (const { programme_id: programmeId, interview_id: interviewId } of due) {
      try {
        counted += await this.options.db.transaction().execute(async (trx) => {
          await lockDiscoveryProgramme(trx, programmeId);
          // Read again under the lock: the group is whoever is uncounted now.
          const group = await uncounted(trx).innerJoin("discovery_participants as p", "p.id", "i.participant_id")
            .select(["i.id", "s.id as session_id", "s.organiser", "p.actor_id"])
            .where("i.programme_id", "=", programmeId).where("i.interview_id", "=", interviewId)
            .limit(INTERVIEW_LIMITS.invitesPerProgrammeMax).execute();
          // Who organises is asked again, as for a cohort. Someone found to organise is marked,
          // so the selection above stops offering a group that cannot form.
          const organises = await currentOrganisers(trx, programmeId, interviewId, this.eligibility());
          const promoted: string[] = [];
          let authors = 0;
          for (const member of group) {
            if (member.organiser) continue;
            if (await organises(member.actor_id)) promoted.push(member.session_id);
            else authors += 1;
          }
          if (promoted.length) await trx.updateTable("discovery_interview_sessions").set({ organiser: true }).where("id", "in", promoted).execute();
          if (authors < ATTRIBUTION_K) return 0;
          // Only the day is stored, and `updated_at` stays: nothing by name records this step.
          await trx.updateTable("discovery_invitations").set({ completion_counted_at: dayStart })
            .where("id", "in", group.map((member) => member.id)).execute();
          await appendDiscoveryEvent(trx, programmeId, "session.state", { interviewId }, now);
          return group.length;
        });
      } catch (error: unknown) {
        // One interview failing must not hold back the groups after it. The sweep still reports it.
        failure ??= error;
      }
    }
    if (failure) throw failure;
    return counted;
  }

  /** The consent card for a draft, with the hash an agreement must send back and the record stores. */
  private card(draft: InterviewDraft): ConsentCard {
    const text = consentCardText({ interviewer: draft.interviewer.name, maxMinutes: draft.interviewer.maxMinutes, mode: "text", audioRetentionDays: this.options.audioRetentionDays ?? 30 });
    return { policyVersion: CONSENT_POLICY_VERSION, text, cardHash: sha256(text) };
  }

  private async findInvitation(db: DiscoveryDb | DiscoveryTrx, programmeId: string, interviewId: string, actorId: string) {
    return db.selectFrom("discovery_invitations as i")
      .innerJoin("discovery_participants as p", "p.id", "i.participant_id")
      .select(["i.id", "i.participant_id", "i.status"])
      .where("i.programme_id", "=", programmeId)
      .where("i.interview_id", "=", interviewId)
      .where("p.programme_id", "=", programmeId)
      .where("p.actor_id", "=", actorId)
      .executeTakeFirst();
  }

  async mine(programmeId: string, interviewId: string, actorId: string, options: { allowUninvited?: boolean } = {}): Promise<MyInterview> {
    const invitation = await this.findInvitation(this.options.db, programmeId, interviewId, actorId);
    if (!invitation && !options.allowUninvited) throw new DiscoveryError("forbidden");
    const interview = await this.options.interviews.get(programmeId, interviewId);
    const session = invitation
      ? await this.options.db.selectFrom("discovery_interview_sessions").selectAll().where("invitation_id", "=", invitation.id).where("state", "!=", "deleted").executeTakeFirst()
      : undefined;
    return {
      interviewId,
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
    const sessionId = await this.options.db.transaction().execute(async (trx) => {
      await lockDiscoveryProgramme(trx, programmeId);
      const invited = await this.findInvitation(trx, programmeId, interviewId, actor.actorId);
      if (!invited && !options.allowCreate) throw new DiscoveryError("forbidden");
      // Status and questions are read under the interview lock: an archive or an edit that
      // commits first wins, and once this session exists the questions are frozen (update guard).
      const locked = await sql<{ status: string; draft: unknown }>`SELECT status, draft FROM discovery_interviews WHERE id = ${interviewId} AND programme_id = ${programmeId} FOR UPDATE`.execute(trx);
      const lockedRow = locked.rows[0];
      if (!lockedRow) throw new DiscoveryError("not_found");
      if (lockedRow.status !== "published") throw new DiscoveryError("invalid_request");
      const draft = parseDraft(lockedRow.draft);
      const script = interviewScript(draft);
      if (!script.length) throw new DiscoveryError("invalid_request");
      const at = this.now();
      const { participantId, invitationId } = invited
        ? { participantId: invited.participant_id, invitationId: invited.id }
        : await this.enrol(trx, programmeId, interviewId, actor, at);
      // One live session per invitation: a repeated start returns it; consent was recorded when it began.
      const live = await trx.selectFrom("discovery_interview_sessions").select("id").where("invitation_id", "=", invitationId).where("state", "<>", "deleted").executeTakeFirst();
      if (live) return live.id;
      // The interview lock is held, so this is the card that stays in force until we commit.
      const card = this.card(draft);
      if (consent.cardHash !== card.cardHash) throw new DiscoveryError("revision_conflict", { current: card });
      const inserted = await trx.insertInto("discovery_interview_sessions").values({
        id: newDiscoveryId("session"), programme_id: programmeId, interview_id: interviewId, invitation_id: invitationId, participant_id: participantId,
        state: "active", mode: "text", max_minutes: draft.interviewer.maxMinutes, question_index: 0, revision: 1, show_name: false, keep_audio: false,
        organiser: await this.organises(trx, programmeId, interviewId, actor.actorId, actor.role),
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
      await appendDiscoveryEvent(trx, programmeId, "session.state", { interviewId }, at);
      return id;
    });
    return this.get(sessionId, actor.actorId);
  }

  /** An admin principal, the programme's owner or creator, or the interview's author. */
  private async organises(trx: DiscoveryTrx, programmeId: string, interviewId: string, actorId: string, role?: "admin" | "member"): Promise<boolean> {
    if (role === "admin") return true;
    return (await currentOrganisers(trx, programmeId, interviewId, this.eligibility()))(actorId);
  }

  private eligibility(known: ReadonlyArray<string | null | undefined> = []): CohortEligibility {
    return { isOrganiser: this.options.isOrganiser, known };
  }

  /** Enrol an authorised participant under the programme and interview locks. */
  private async enrol(trx: DiscoveryTrx, programmeId: string, interviewId: string, actor: SessionActor, at: Date) {
    await trx
      .insertInto("discovery_participants")
      .values({ id: newDiscoveryId("participant"), programme_id: programmeId, kind: "member", actor_id: actor.actorId, email_hmac: null, email_enc: null, display_name: actor.displayName.slice(0, 120) || "Member", role_label: "", team_label: "", labels_revision: 1, created_at: at })
      .onConflict((oc) => oc.columns(["programme_id", "actor_id"]).where("actor_id", "is not", null).doNothing())
      .execute();
    const participant = await trx.selectFrom("discovery_participants").select("id").where("programme_id", "=", programmeId).where("actor_id", "=", actor.actorId).executeTakeFirstOrThrow();
    // A new invitation counts against the programme cap (callers hold the programme lock).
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
  async decline(programmeId: string, interviewId: string, actor: SessionActor, cardHash: string): Promise<void> {
    const at = this.now();
    await this.options.db.transaction().execute(async (trx) => {
      // Same lock order as start(): a start that commits first makes this decline fail, and vice versa.
      await lockDiscoveryProgramme(trx, programmeId);
      const invitation = await this.findInvitation(trx, programmeId, interviewId, actor.actorId);
      if (!invitation) throw new DiscoveryError("forbidden");
      const locked = await sql<{ draft: unknown }>`SELECT draft FROM discovery_interviews WHERE id = ${interviewId} AND programme_id = ${programmeId} FOR UPDATE`.execute(trx);
      if (!locked.rows[0]) throw new DiscoveryError("not_found");
      const draft = parseDraft(locked.rows[0].draft);
      const { participant_id: participantId, id: invitationId } = invitation;
      const card = this.card(draft);
      if (cardHash !== card.cardHash) throw new DiscoveryError("revision_conflict", { current: card });
      const live = await trx.selectFrom("discovery_interview_sessions").select("id").where("invitation_id", "=", invitationId).where("state", "not in", ["deleted", "declined"]).executeTakeFirst();
      if (live) throw new DiscoveryError("invalid_request");
      await trx.insertInto("discovery_consents").values({ programme_id: programmeId, participant_id: participantId, subject: interviewId, decision: "declined", policy_version: CONSENT_POLICY_VERSION, text_sha256: cardHash, channel: "matrix", at }).execute();
      await trx.updateTable("discovery_invitations").set({ status: "declined", progress: null, updated_at: at }).where("id", "=", invitationId).execute();
      await appendDiscoveryEvent(trx, programmeId, "invitation.changed", { interviewId, status: "declined" }, at);
    });
  }

  private async row(sessionId: string, actorId: string, trx?: DiscoveryTrx): Promise<SessionRow> {
    const query = (trx ?? this.options.db)
      .selectFrom("discovery_interview_sessions as s")
      .innerJoin("discovery_participants as p", "p.id", "s.participant_id")
      .selectAll("s")
      .where("s.id", "=", sessionId)
      .where("p.actor_id", "=", actorId);
    const row = await (trx ? query.forUpdate("s") : query).executeTakeFirst();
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
    // The hidden-name preview (R10). Until this person's own transcript is released the label
    // is the guaranteed fallback: a label counted from live shares would change the moment a
    // teammate pressed Share, and whoever watches their own preview would see that. After the
    // release it is the label the transcript carries, which was fixed with its cohort.
    const hiddenNameLabel = !row.show_name && row.released_attribution
      ? row.released_attribution
      : attributionFor({ roleLabel: participant.role_label, teamLabel: participant.team_label, displayName: participant.display_name, showName: false }, { sameRoleInTeam: 0, inTeam: 0 }).label;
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
      maxMinutes: row.max_minutes,
      startedAt: isoOrNull(row.started_at),
      endedAt: isoOrNull(row.ended_at),
      hiddenNameLabel,
      displayName: participant.display_name,
    };
  }

  /** Revision-checked single write from the allowed source states; returns the new row or throws 409. */
  private async write(trx: DiscoveryTrx, row: SessionRow, baseRevision: number, to: SessionState | null, patch: Partial<Pick<SessionRow, "question_index" | "ended_at" | "shared_at" | "show_name" | "keep_audio" | "organiser" | "last_active_at">>): Promise<SessionRow> {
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
    if (to && to !== row.state && to !== "shared") await appendDiscoveryEvent(trx, row.programme_id, "session.state", { interviewId: row.interview_id }, at);
    return updated;
  }

  private async nextSeq(trx: DiscoveryTrx, sessionId: string): Promise<number> {
    const max = await trx.selectFrom("discovery_transcript_segments").select((eb) => eb.fn.max("seq").as("seq")).where("session_id", "=", sessionId).executeTakeFirst();
    const next = Number(max?.seq ?? 0) + 1;
    if (next > SESSION_LIMITS.segmentsMax) throw new DiscoveryError("payload_too_large");
    return next;
  }

  private async endWithClosing(trx: DiscoveryTrx, row: SessionRow, baseRevision: number, at: Date, text: string): Promise<void> {
    await this.write(trx, row, baseRevision, "ended", { last_active_at: at, ended_at: at });
    const seq = await this.nextSeq(trx, row.id);
    await trx.insertInto("discovery_transcript_segments").values({ session_id: row.id, seq, speaker: "interviewer", text, topic_id: null, edited: false, at }).execute();
    await trx.updateTable("discovery_invitations").set({ progress: PROGRESS.reviewing, updated_at: at }).where("id", "=", row.invitation_id).execute();
  }

  /**
   * Text answer (R8 "Type instead"): stores the answer and asks the next question, or closes after
   * the last one. Past the hard stop (maxMinutes + grace) the answer is not stored: the session
   * ends instead and the closing line says so.
   */
  async answer(sessionId: string, actorId: string, baseRevision: number, text: string): Promise<RespondentSession> {
    await this.options.db.transaction().execute(async (trx) => {
      const row = await this.row(sessionId, actorId, trx);
      if (Number(row.revision) !== baseRevision) throw new DiscoveryError("revision_conflict");
      if (row.state !== "active") throw new DiscoveryError("invalid_request");
      const at = this.now();
      if (reachedDeadline(row, at)) {
        await this.endWithClosing(trx, row, baseRevision, at, CLOSING_TIME_UP);
        return;
      }
      const { draft } = await trx.selectFrom("discovery_interviews").select("draft").where("id", "=", row.interview_id).executeTakeFirstOrThrow();
      const script = interviewScript(parseDraft(draft));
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
    await this.options.db.transaction().execute(async (trx) => {
      const row = await this.row(sessionId, actorId, trx);
      const at = this.now();
      const overTime = (row.state === "active" || row.state === "paused") && reachedDeadline(row, at);
      if (action === "end" || overTime) {
        await this.endWithClosing(trx, row, baseRevision, at, overTime ? CLOSING_CONTROL_TIME_UP : CLOSING);
        return;
      }
      const pausing = action === "pause";
      await this.write(trx, row, baseRevision, pausing ? "paused" : "active", { last_active_at: at });
      await trx.updateTable("discovery_invitations").set({ progress: pausing ? PROGRESS.paused : PROGRESS.answering, updated_at: at }).where("id", "=", row.invitation_id).execute();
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

  /**
   * Share (R10): record consent and publish eligible evidence together. Whether the respondent
   * organises the programme is checked again here, since a role can change after the start.
   */
  async share(sessionId: string, actorId: string, baseRevision: number, choices: { showName: boolean; keepAudio: boolean }, role?: "admin" | "member"): Promise<RespondentSession> {
    const row = await this.row(sessionId, actorId);
    await this.options.db.transaction().execute(async (trx) => {
      await lockDiscoveryProgramme(trx, row.programme_id);
      const at = this.now();
      const organiser = row.organiser || await this.organises(trx, row.programme_id, row.interview_id, actorId, role);
      await this.write(trx, row, baseRevision, "shared", { shared_at: at, show_name: choices.showName, keep_audio: choices.keepAudio, organiser });
      await trx.insertInto("discovery_consents").values({
        programme_id: row.programme_id, participant_id: row.participant_id, subject: row.id, decision: "shared",
        policy_version: CONSENT_POLICY_VERSION, text_sha256: sha256(shareConsentText(choices)), channel: "matrix", at,
        show_name: choices.showName, keep_audio: choices.keepAudio,
      }).execute();
      // Completion is recorded now, whatever happens to the transcript. Someone who shows their
      // name is published under it in this transaction, so the roster can say so at once.
      // A hidden-name share changes no named row, now or later, and no count: see discloseCompletions.
      await trx.updateTable("discovery_invitations")
        .set({ completed_at: at, ...(choices.showName ? { status: "done" as const, progress: "Done", updated_at: at } : {}) })
        .where("id", "=", row.invitation_id).execute();
      // Every candidate's role is asked again here. Whoever shares as an admin is one of them.
      // A named Share is published by its own ID here; the anonymous backlog is handled apart from it.
      await publishSharedTranscripts(trx, row.programme_id, row.interview_id, at, this.eligibility(role === "admin" ? [actorId] : []), choices.showName ? row.id : null);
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
      await appendDiscoveryEvent(trx, row.programme_id, "session.state", { interviewId: row.interview_id }, at);
    });
  }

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
        await appendDiscoveryEvent(trx, row.programme_id, "session.state", { interviewId: row.interview_id }, now);
        return true;
      });
      if (done) expired += 1;
    }
    return expired;
  }

  /**
   * `readerId` is the admin asking. They organise the programme now, so a cohort in which they
   * wrote a transcript must hold ATTRIBUTION_K other authors to be served to them.
   */
  sharedTranscripts(programmeId: string, interviewId: string, cursor: string | null = null, pageSize?: number, readerId: string | null = null): Promise<SharedTranscriptList> {
    return listReleasedTranscripts(this.options.db, programmeId, interviewId, cursor, pageSize, this.eligibility([readerId]));
  }
}

export { ATTRIBUTION_K, populationFor };
