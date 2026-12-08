import { sql, type Selectable } from "kysely";
import {
  INTERVIEW_LIMITS,
  InterviewDraftSchema,
  InvitationBatchSchema,
  PublishableInterviewSchema,
  remindEligibility,
  type Interview,
  type InterviewDraft,
  type InvitationBatch,
  type InvitationBatchResult,
  type InvitationCounts,
  type InvitationRow,
  type RemindResult,
  PROGRAMME_INVITATIONS_PAGE,
  type InvitationFilter,
  type ProgrammeInvitationList,
} from "@matrix-os/contracts/discovery";
import type { DiscoveryDb, DiscoveryInterviewsTable, DiscoveryTrx } from "./database.js";
import { DiscoveryError } from "./errors.js";
import { appendDiscoveryEvent } from "./events.js";
import type { DiscoveryHostKey } from "./host-key.js";
import { newDiscoveryId } from "./ids.js";

/**
 * swarm-stub: WS-4 inbox push (source `discovery`, kind `discovery.interview_invite`).
 * Carries ids only; the inbox item renders its own copy.
 */
export interface DiscoveryInboxPort {
  push(item: { kind: "discovery.interview_invite"; actorId: string; programmeId: string; interviewId: string; invitationId: string; reminder: boolean }): Promise<void>;
}

/** swarm-stub: platform mailer / WS-16 Gmail send (spec A3). Absent means "not sent". */
export interface DiscoveryMailerPort {
  sendInvite(input: { to: string; interviewId: string; invitationId: string; reminder: boolean }): Promise<void>;
}

export interface InterviewServiceOptions {
  db: DiscoveryDb;
  hostKey: () => Promise<DiscoveryHostKey>;
  inbox?: DiscoveryInboxPort | null;
  mailer?: DiscoveryMailerPort | null;
  now?: () => Date;
  warn?: (event: string, error: unknown) => void;
}

const EMPTY_COUNTS: InvitationCounts = { invited: 0, in_progress: 0, done: 0, declined: 0, abandoned: 0, expired: 0 };
// An interrupted gateway leaves a reclaimable reservation, with no attempt spent.
const REMINDER_CLAIM_MS = 5 * 60_000;
const iso = (value: Date | string) => new Date(value).toISOString();
const isoOrNull = (value: Date | string | null) => (value ? iso(value) : null);
const dateOnly = (value: Date | string | null): string | null => {
  if (!value) return null;
  if (typeof value === "string") return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
};

type InterviewRow = Selectable<DiscoveryInterviewsTable>;
type InvitationRecipient = { kind: "member" | "external"; actorId: string | null; email: string | null };

/**
 * Serialises writers of one programme. Every Discover write that also locks an interview,
 * invitation or session takes this first (programme → interview → the rest), so no two can
 * wait on each other. NO KEY UPDATE is enough: it excludes other writers and a programme
 * delete, but not the foreign-key check of an insert that references the programme.
 */
export async function lockDiscoveryProgramme(trx: DiscoveryTrx, programmeId: string): Promise<void> {
  await sql`SELECT id FROM discovery_programmes WHERE id = ${programmeId} FOR NO KEY UPDATE`.execute(trx);
}

function draftOf(row: InterviewRow): InterviewDraft {
  return InterviewDraftSchema.parse(typeof row.draft === "string" ? JSON.parse(row.draft) : row.draft);
}

/** The part of a draft a running session depends on: topic order, requiredness and questions. */
function questionShape(draft: InterviewDraft): string {
  return JSON.stringify(draft.topics.map((t) => [t.id, t.title, t.required, t.questions]));
}

export class InterviewService {
  private readonly now: () => Date;
  private readonly warn: (event: string, error: unknown) => void;
  constructor(private readonly options: InterviewServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.warn = options.warn ?? ((event, error) => console.warn(`[discovery] ${event}`, error instanceof Error ? error.name : "UnknownError"));
  }

  private async countsFor(interviewIds: string[]): Promise<Map<string, InvitationCounts>> {
    const result = new Map<string, InvitationCounts>();
    if (!interviewIds.length) return result;
    const rows = await this.options.db
      .selectFrom("discovery_invitations")
      .select(["interview_id", "status", (eb) => eb.fn.countAll<string>().as("n")])
      .where("interview_id", "in", interviewIds)
      .groupBy(["interview_id", "status"])
      .execute();
    for (const row of rows) {
      const counts = result.get(row.interview_id) ?? { ...EMPTY_COUNTS };
      counts[row.status] = Number(row.n);
      result.set(row.interview_id, counts);
    }
    return result;
  }

  private toInterview(row: InterviewRow, counts: InvitationCounts | undefined): Interview {
    return {
      id: row.id,
      programmeId: row.programme_id,
      status: row.status,
      revision: Number(row.revision),
      draft: draftOf(row),
      counts: counts ?? { ...EMPTY_COUNTS },
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      publishedAt: isoOrNull(row.published_at),
    };
  }

  async list(programmeId: string): Promise<Interview[]> {
    const rows = await this.options.db
      .selectFrom("discovery_interviews")
      .selectAll()
      .where("programme_id", "=", programmeId)
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(100)
      .execute();
    const counts = await this.countsFor(rows.map((row) => row.id));
    return rows.map((row) => this.toInterview(row, counts.get(row.id)));
  }

  private async row(programmeId: string, interviewId: string): Promise<InterviewRow> {
    const row = await this.options.db.selectFrom("discovery_interviews").selectAll().where("id", "=", interviewId).where("programme_id", "=", programmeId).executeTakeFirst();
    if (!row) throw new DiscoveryError("not_found");
    return row;
  }

  async get(programmeId: string, interviewId: string): Promise<Interview> {
    const row = await this.row(programmeId, interviewId);
    return this.toInterview(row, (await this.countsFor([row.id])).get(row.id));
  }

  async create(programmeId: string, actorId: string, draft: InterviewDraft): Promise<Interview> {
    const parsed = InterviewDraftSchema.parse(draft);
    const id = newDiscoveryId("interview");
    const at = this.now();
    await this.options.db.transaction().execute(async (trx) => {
      await lockDiscoveryProgramme(trx, programmeId);
      const existing =await trx.selectFrom("discovery_interviews").select((eb) => eb.fn.countAll<string>().as("n")).where("programme_id", "=", programmeId).executeTakeFirstOrThrow();
      if (Number(existing.n) >= INTERVIEW_LIMITS.interviewsPerProgrammeMax) throw new DiscoveryError("discovery_capacity");
      await trx
        .insertInto("discovery_interviews")
        .values({ id, programme_id: programmeId, status: "draft", revision: 1, draft: JSON.stringify(parsed), created_by: actorId, created_at: at, updated_at: at, published_at: null })
        .execute();
      await appendDiscoveryEvent(trx, programmeId, "programme.updated", { interviewId: id, revision: 1, status: "draft" }, at);
    });
    return this.get(programmeId, id);
  }

  /** One revision-checked write; on a stale base the caller gets 409 with the current interview. */
  private async transition(
    programmeId: string,
    interviewId: string,
    baseRevision: number,
    allowed: ReadonlyArray<InterviewRow["status"]>,
    patch: (row: InterviewRow) => { status?: InterviewRow["status"]; draft?: InterviewDraft; publishedAt?: Date },
    /** Runs inside the transaction after the row is updated (and so locked); throwing rolls back. */
    guard?: (trx: DiscoveryTrx, row: InterviewRow) => Promise<void>,
  ): Promise<Interview> {
    const current = await this.row(programmeId, interviewId);
    if (!allowed.includes(current.status)) throw new DiscoveryError("invalid_request");
    const change = patch(current);
    const at = this.now();
    const ok = await this.options.db.transaction().execute(async (trx) => {
      // Programme before interview, like invite: the event insert below needs the programme row too.
      await lockDiscoveryProgramme(trx, programmeId);
      const updated = await trx
        .updateTable("discovery_interviews")
        .set((eb) => ({
          ...(change.status ? { status: change.status } : {}),
          ...(change.draft ? { draft: JSON.stringify(change.draft) } : {}),
          ...(change.publishedAt ? { published_at: change.publishedAt } : {}),
          revision: eb("revision", "+", 1) as never,
          updated_at: at,
        }))
        .where("id", "=", interviewId)
        .where("programme_id", "=", programmeId)
        .where("revision", "=", String(baseRevision))
        .where("status", "in", [...allowed])
        .returning(["revision", "status"])
        .executeTakeFirst();
      if (!updated) return false;
      if (guard) await guard(trx, current);
      await appendDiscoveryEvent(trx, programmeId, "programme.updated", { interviewId, revision: Number(updated.revision), status: updated.status }, at);
      return true;
    });
    if (!ok) throw new DiscoveryError("revision_conflict", { current: await this.get(programmeId, interviewId) });
    return this.get(programmeId, interviewId);
  }

  update(programmeId: string, interviewId: string, baseRevision: number, draft: InterviewDraft): Promise<Interview> {
    const parsed = InterviewDraftSchema.parse(draft);
    return this.transition(programmeId, interviewId, baseRevision, ["draft", "published"], (row) => {
      // A published interview stays publishable: edits may not empty it.
      if (row.status === "published" && !PublishableInterviewSchema.safeParse(parsed).success) throw new DiscoveryError("invalid_request");
      return { draft: parsed };
    }, async (trx, row) => {
      // Sessions walk the question list by index: once anyone has started, topics and questions
      // are frozen (title, purpose and interviewer settings stay editable).
      if (row.status !== "published" || questionShape(draftOf(row)) === questionShape(parsed)) return;
      const started = await trx.selectFrom("discovery_interview_sessions").select("id").where("interview_id", "=", interviewId).where("state", "<>", "deleted").limit(1).executeTakeFirst();
      if (started) throw new DiscoveryError("invalid_request");
    });
  }

  publish(programmeId: string, interviewId: string, baseRevision: number): Promise<Interview> {
    return this.transition(programmeId, interviewId, baseRevision, ["draft"], (row) => {
      if (!PublishableInterviewSchema.safeParse(draftOf(row)).success) throw new DiscoveryError("invalid_request");
      return { status: "published", publishedAt: this.now() };
    });
  }

  archive(programmeId: string, interviewId: string, baseRevision: number): Promise<Interview> {
    // An archived draft keeps a null publishedAt: it was never published.
    return this.transition(programmeId, interviewId, baseRevision, ["draft", "published"], () => ({ status: "archived" }));
  }

  /**
   * Adds people idempotently: participants are unique per programme (member
   * actor or email HMAC) and invitations per interview, both `ON CONFLICT DO
   * NOTHING`. The programme row lock serialises the per-programme cap check
   * (lock order: programme → interview).
   */
  async invite(programmeId: string, interviewId: string, input: InvitationBatch): Promise<InvitationBatchResult> {
    const batch = InvitationBatchSchema.parse(input);
    await this.row(programmeId, interviewId);
    const key = batch.people.some((person) => person.kind === "external") ? await this.options.hostKey() : null;
    const at = this.now();
    const prepared = batch.people.map((person) => {
      if (person.kind === "member") {
        return { kind: "member" as const, actorId: person.actorId, emailHmac: null, emailEnc: null, email: null, displayName: person.displayName, roleLabel: person.roleLabel, teamLabel: person.teamLabel };
      }
      const display = person.displayName?.trim() || person.email.split("@")[0]!.slice(0, 120);
      return { kind: "external" as const, actorId: null, emailHmac: key!.emailHmac(person.email), emailEnc: key!.encrypt(person.email), email: person.email, displayName: display, roleLabel: person.roleLabel, teamLabel: person.teamLabel };
    });
    const unique = [...new Map(prepared.map((p) => [p.actorId ?? p.emailHmac!, p])).values()];

    const created = await this.options.db.transaction().execute(async (trx) => {
      await lockDiscoveryProgramme(trx, programmeId);
      // The status is read under the interview lock: an archive that commits first wins.
      const locked = await sql<{ status: string }>`SELECT status FROM discovery_interviews WHERE id = ${interviewId} FOR UPDATE`.execute(trx);
      if (locked.rows[0]?.status !== "published") throw new DiscoveryError("invalid_request");
      const participantIds = await this.ensureParticipants(trx, programmeId, unique, at);
      // Only rows this batch adds count against the cap, so a retried batch stays idempotent.
      const already = await trx.selectFrom("discovery_invitations").select((eb) => eb.fn.countAll<string>().as("n")).where("interview_id", "=", interviewId).where("participant_id", "in", participantIds).executeTakeFirstOrThrow();
      const adding = unique.length - Number(already.n);
      const total = await trx.selectFrom("discovery_invitations").select((eb) => eb.fn.countAll<string>().as("n")).where("programme_id", "=", programmeId).executeTakeFirstOrThrow();
      if (adding > 0 && Number(total.n) + adding > INTERVIEW_LIMITS.invitesPerProgrammeMax) throw new DiscoveryError("discovery_capacity");
      const inserted = await trx
        .insertInto("discovery_invitations")
        .values(unique.map((person, index) => ({
          id: newDiscoveryId("invitation"),
          programme_id: programmeId,
          interview_id: interviewId,
          participant_id: participantIds[index]!,
          status: "invited" as const,
          progress: null,
          message: batch.message,
          remind_count: 0,
          last_reminded_at: null,
          invited_at: at,
          due_at: batch.dueAt,
          updated_at: at,
        })))
        .onConflict((oc) => oc.columns(["interview_id", "participant_id"]).doNothing())
        .returning(["id", "participant_id"])
        .execute();
      if (inserted.length) await appendDiscoveryEvent(trx, programmeId, "invitation.changed", { interviewId, added: inserted.length }, at);
      return inserted.map((row) => ({ invitationId: row.id, person: unique[participantIds.indexOf(row.participant_id)]! }));
    });
    // Delivery runs after commit; a failed send leaves the invitation in place for Remind.
    const accepted = await Promise.all(created.map(({ invitationId, person }) => this.deliver(programmeId, interviewId, invitationId, person, false)));
    const delivered = accepted.filter(Boolean).length;
    return { added: created.length, alreadyInvited: unique.length - created.length, delivered, notDelivered: created.length - delivered };
  }

  private async ensureParticipants(
    trx: DiscoveryTrx,
    programmeId: string,
    people: Array<{ kind: "member" | "external"; actorId: string | null; emailHmac: string | null; emailEnc: string | null; displayName: string; roleLabel: string; teamLabel: string }>,
    at: Date,
  ): Promise<string[]> {
    const ids: string[] = [];
    for (const person of people) {
      await trx
        .insertInto("discovery_participants")
        .values({
          id: newDiscoveryId("participant"),
          programme_id: programmeId,
          kind: person.kind,
          actor_id: person.actorId,
          email_hmac: person.emailHmac,
          email_enc: person.emailEnc,
          display_name: person.displayName,
          role_label: person.roleLabel,
          team_label: person.teamLabel,
          labels_revision: 1,
          created_at: at,
        })
        .onConflict((oc) => (person.actorId ? oc.columns(["programme_id", "actor_id"]).where("actor_id", "is not", null) : oc.columns(["programme_id", "email_hmac"]).where("email_hmac", "is not", null)).doNothing())
        .execute();
      const row = await trx
        .selectFrom("discovery_participants")
        .select("id")
        .where("programme_id", "=", programmeId)
        .where(person.actorId ? "actor_id" : "email_hmac", "=", (person.actorId ?? person.emailHmac)!)
        .executeTakeFirstOrThrow();
      ids.push(row.id);
    }
    return ids;
  }

  /** True only when an inbox or mailer accepted the send; no port, no address or a failed send is false. */
  private async deliver(
    programmeId: string,
    interviewId: string,
    invitationId: string,
    person: InvitationRecipient,
    reminder: boolean,
  ): Promise<boolean> {
    try {
      if (person.kind === "member" && person.actorId && this.options.inbox) {
        await this.options.inbox.push({ kind: "discovery.interview_invite", actorId: person.actorId, programmeId, interviewId, invitationId, reminder });
        return true;
      }
      if (person.kind === "external" && person.email && this.options.mailer) {
        await this.options.mailer.sendInvite({ to: person.email, interviewId, invitationId, reminder });
        return true;
      }
    } catch (error: unknown) {
      this.warn("discovery_invite_delivery_failed", error);
    }
    return false;
  }

  /** The organiser projection: status and coarse progress by name, never content. */
  async invitations(programmeId: string, interviewId: string): Promise<{ items: InvitationRow[]; counts: InvitationCounts }> {
    await this.row(programmeId, interviewId);
    const rows = await this.options.db
      .selectFrom("discovery_invitations as i")
      .innerJoin("discovery_participants as p", "p.id", "i.participant_id")
      .select(["i.id", "i.status", "i.progress", "i.remind_count", "i.last_reminded_at", "i.invited_at", sql<string | null>`to_char(i.due_at, 'YYYY-MM-DD')`.as("due_at"), "p.kind", "p.display_name", "p.role_label", "p.team_label"])
      .where("i.interview_id", "=", interviewId)
      .orderBy("i.invited_at", "desc")
      .orderBy("i.id", "desc")
      .limit(INTERVIEW_LIMITS.invitesPerProgrammeMax)
      .execute();
    const counts = { ...EMPTY_COUNTS };
    const items = rows.map((row): InvitationRow => {
      counts[row.status] += 1;
      return {
        id: row.id,
        participant: { kind: row.kind, displayName: row.display_name, roleLabel: row.role_label, teamLabel: row.team_label },
        status: row.status,
        progress: row.progress,
        remindCount: row.remind_count,
        invitedAt: iso(row.invited_at),
        lastRemindedAt: isoOrNull(row.last_reminded_at),
        dueAt: dateOnly(row.due_at),
      };
    });
    return { items, counts };
  }

  /** Home count links: the programme's invitations by status and/or team, newest first (status and names only, like the per-interview list). */
  async programmeInvitations(programmeId: string, filter: InvitationFilter): Promise<ProgrammeInvitationList> {
    let query = this.options.db
      .selectFrom("discovery_invitations as i")
      .innerJoin("discovery_participants as p", "p.id", "i.participant_id")
      .innerJoin("discovery_interviews as v", "v.id", "i.interview_id")
      .where("i.programme_id", "=", programmeId);
    if (filter.status) query = query.where("i.status", "=", filter.status);
    if (filter.team) query = query.where("p.team_label", "=", filter.team);
    const [rows, total] = await Promise.all([
      query.select(["i.id", "i.interview_id", "v.draft", "i.status", "i.progress", "i.remind_count", "i.last_reminded_at", "i.invited_at", sql<string | null>`to_char(i.due_at, 'YYYY-MM-DD')`.as("due_at"), "p.kind", "p.display_name", "p.role_label", "p.team_label"])
        .orderBy("i.invited_at", "desc").orderBy("i.id", "desc").limit(PROGRAMME_INVITATIONS_PAGE).execute(),
      query.select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow(),
    ]);
    return {
      total: Number(total.n),
      items: rows.map((row) => {
        const draft = typeof row.draft === "string" ? JSON.parse(row.draft) as { title?: string } : row.draft as { title?: string };
        return {
          id: row.id,
          interviewId: row.interview_id,
          interviewTitle: (draft?.title ?? "").slice(0, INTERVIEW_LIMITS.titleMax),
          participant: { kind: row.kind, displayName: row.display_name, roleLabel: row.role_label, teamLabel: row.team_label },
          status: row.status,
          progress: row.progress,
          remindCount: row.remind_count,
          invitedAt: iso(row.invited_at),
          lastRemindedAt: isoOrNull(row.last_reminded_at),
          dueAt: dateOnly(row.due_at),
        };
      }),
    };
  }

  /** ≤2 reminders per person, ≥24 h apart, enforced in the UPDATE so concurrent clicks remind once. */
  async remind(programmeId: string, interviewId: string, invitationIds: string[]): Promise<RemindResult> {
    await this.row(programmeId, interviewId);
    const candidates = await this.options.db.selectFrom("discovery_invitations as i")
      .innerJoin("discovery_participants as p", "p.id", "i.participant_id")
      .select(["i.id", "i.status", "i.remind_count", "i.last_reminded_at", "i.invited_at", "p.kind", "p.actor_id", "p.email_enc"])
      .where("i.interview_id", "=", interviewId).where("i.id", "in", invitationIds).execute();
    const byId = new Map(candidates.map((row) => [row.id, row]));
    const targets = new Map<string, InvitationRecipient>();
    const skipped: RemindResult["skipped"] = [];
    let notDelivered = 0;
    let key: DiscoveryHostKey | null = null;
    const at = this.now();
    for (const id of new Set(invitationIds)) {
      const row = byId.get(id);
      if (!row) {
        skipped.push({ id, reason: "not_found" });
        continue;
      }
      const reason = remindEligibility({ status: row.status, remindCount: row.remind_count, lastRemindedAt: isoOrNull(row.last_reminded_at), invitedAt: iso(row.invited_at) }, at);
      if (reason !== "ok") {
        skipped.push({ id, reason });
      } else if (row.kind === "member" && row.actor_id && this.options.inbox) {
        targets.set(id, { kind: "member", actorId: row.actor_id, email: null });
      } else if (row.kind === "external" && row.email_enc && this.options.mailer) {
        key ??= await this.options.hostKey();
        try {
          targets.set(id, { kind: "external", actorId: null, email: key.decrypt(row.email_enc) });
        } catch (error: unknown) {
          this.warn("discovery_email_decrypt_failed", error);
          skipped.push({ id, reason: "delivery_failed" });
          notDelivered += 1;
        }
      } else {
        skipped.push({ id, reason: "no_channel" });
      }
    }
    if (!targets.size) return { reminded: [], skipped, delivered: 0, notDelivered };

    const claimedAt = this.now();
    const staleClaim = new Date(claimedAt.getTime() - REMINDER_CLAIM_MS);
    const cutoff = new Date(at.getTime() - INTERVIEW_LIMITS.remindMinGapMs);
    const claimed = await this.options.db.transaction().execute(async (trx) => {
      await lockDiscoveryProgramme(trx, programmeId);
      return trx.updateTable("discovery_invitations").set({ reminder_claimed_at: claimedAt })
        .where("interview_id", "=", interviewId)
        .where("id", "in", [...targets.keys()])
        .where("status", "in", ["invited", "in_progress", "abandoned"])
        .where("remind_count", "<", INTERVIEW_LIMITS.remindMaxPerPerson)
        .where((eb) => eb(eb.fn.coalesce("last_reminded_at", "invited_at"), "<=", cutoff))
        .where((eb) => eb.or([eb("reminder_claimed_at", "is", null), eb("reminder_claimed_at", "<", staleClaim)]))
        .returning("id").execute();
    });
    const claimedIds = new Set(claimed.map((row) => row.id));
    for (const id of targets.keys()) {
      if (!claimedIds.has(id)) skipped.push({ id, reason: "in_flight" });
    }
    if (!claimed.length) return { reminded: [], skipped, delivered: 0, notDelivered };

    // Send outside the transaction. Only the owner of the reservation can settle it.
    const outcomes = await Promise.all(claimed.map(async ({ id }) => ({
      id, accepted: await this.deliver(programmeId, interviewId, id, targets.get(id)!, true),
    })));
    const accepted = outcomes.filter((row) => row.accepted).map((row) => row.id);
    const rejected = outcomes.filter((row) => !row.accepted).map((row) => row.id);
    const completedAt = this.now();
    const reminded = await this.options.db.transaction().execute(async (trx) => {
      await lockDiscoveryProgramme(trx, programmeId);
      const settle = trx.updateTable("discovery_invitations").where("reminder_claimed_at", "=", claimedAt);
      if (rejected.length) {
        await settle.where("id", "in", rejected).set({ reminder_claimed_at: null }).execute();
      }
      if (!accepted.length) return [];
      const rows = await settle.where("id", "in", accepted)
        .set((eb) => ({ reminder_claimed_at: null, remind_count: eb("remind_count", "+", 1) as never, last_reminded_at: completedAt, updated_at: completedAt }))
        .returning("id").execute();
      if (rows.length) await appendDiscoveryEvent(trx, programmeId, "invitation.changed", { interviewId, reminded: rows.length }, completedAt);
      return rows.map((row) => row.id);
    });
    for (const id of rejected) skipped.push({ id, reason: "delivery_failed" });
    for (const id of accepted) {
      if (!reminded.includes(id)) skipped.push({ id, reason: "in_flight" });
    }
    return { reminded, skipped, delivered: reminded.length, notDelivered: notDelivered + rejected.length };
  }

  /** Overview source: done of invited, per team (R2 coverage). */
  async coverage(programmeId: string): Promise<{ done: number; invited: number; byTeam: Record<string, { invited: number; done: number }> }> {
    const rows = await this.options.db
      .selectFrom("discovery_invitations as i")
      .innerJoin("discovery_participants as p", "p.id", "i.participant_id")
      .select(["p.team_label", "i.status", (eb) => eb.fn.countAll<string>().as("n")])
      .where("i.programme_id", "=", programmeId)
      .groupBy(["p.team_label", "i.status"])
      .execute();
    // Team labels are user text ("__proto__"): a prototype-free record holds only real teams.
    const byTeam: Record<string, { invited: number; done: number }> = Object.create(null);
    let invited = 0;
    let done = 0;
    for (const row of rows) {
      const n = Number(row.n);
      const team = (byTeam[row.team_label] ??= { invited: 0, done: 0 });
      team.invited += n;
      invited += n;
      if (row.status === "done") {
        team.done += n;
        done += n;
      }
    }
    return { done, invited, byTeam };
  }

  async countAll(programmeIds: string[]): Promise<number> {
    if (!programmeIds.length) return 0;
    const row = await this.options.db.selectFrom("discovery_interviews").select((eb) => eb.fn.countAll<string>().as("n")).where("programme_id", "in", programmeIds).where("status", "!=", "archived").executeTakeFirstOrThrow();
    return Number(row.n);
  }
}
