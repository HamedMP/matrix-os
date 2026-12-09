import { sql, type Selectable } from "kysely";
import {
  ATTRIBUTION_K,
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
} from "@matrix-os/contracts/discovery";
import type { DiscoveryDb, DiscoveryInterviewsTable, DiscoveryTrx } from "./database.js";
import { DiscoveryError } from "./errors.js";
import { appendDiscoveryEvent } from "./events.js";
import type { DiscoveryHostKey } from "./host-key.js";
import { newDiscoveryId } from "./ids.js";
import { claimReminders, reconcilableProgrammes, reconcileReminders, REMINDER_LEASE_MS, settleReminders, type DeliveryOutcome, type ReminderScopes } from "./reminder-claims.js";

interface ReminderDeliveryAdapter {
  /**
   * Opt in only when the adapter durably deduplicates a reminder key across failures and restarts.
   * Reusing an accepted key must return acceptance. Use a new scope when the backing dedupe store changes.
   *
   * Delivery deadline (every adapter, with or without a scope): a reminder call reaches the person
   * within REMINDER_DELIVERY_DEADLINE_MS of being made, or never. Queued or retried sends must be
   * dropped once they are that old. Discover keeps a key whose outcome is unknown for that long
   * after its latest attempt before it lets a new reminder go out.
   */
  reminderIdempotencyScope?: string;
}

interface InvitationDelivery {
  reminder: boolean;
  /** Stable for one logical reminder, including after a crash. */
  idempotencyKey?: string;
  signal: AbortSignal;
}

/**
 * swarm-stub: WS-4 inbox push (source `discovery`, kind `discovery.interview_invite`).
 * Carries ids only; the inbox item renders its own copy.
 */
export interface DiscoveryInboxPort extends ReminderDeliveryAdapter {
  push(item: InvitationDelivery & { kind: "discovery.interview_invite"; actorId: string; programmeId: string; interviewId: string; invitationId: string }): Promise<DeliveryAcknowledgement>;
}

/** swarm-stub: platform mailer / WS-16 Gmail send (spec A3). Absent means "not sent". */
export interface DiscoveryMailerPort extends ReminderDeliveryAdapter {
  sendInvite(input: InvitationDelivery & { to: string; interviewId: string; invitationId: string }): Promise<DeliveryAcknowledgement>;
}

/** A negative acknowledgement guarantees the adapter could not have sent. Throws may be ambiguous. */
type DeliveryAcknowledgement = void | "not_delivered";

export interface InterviewServiceOptions {
  db: DiscoveryDb;
  hostKey: () => Promise<DiscoveryHostKey>;
  inbox?: DiscoveryInboxPort | null;
  mailer?: DiscoveryMailerPort | null;
  now?: () => Date;
  warn?: (event: string, error: unknown) => void;
  /** How long one delivery call may take before its outcome counts as unknown. */
  deliveryTimeoutMs?: number;
}

const EMPTY_COUNTS: InvitationCounts = { invited: 0, in_progress: 0, done: 0, declined: 0, abandoned: 0, expired: 0 };
const DELIVERY_TIMEOUT_MS = 15_000;
const iso = (value: Date | string) => new Date(value).toISOString();
const isoOrNull = (value: Date | string | null) => (value ? iso(value) : null);
const dateOnly = (value: Date | string | null): string | null => {
  if (!value) return null;
  if (typeof value === "string") return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
};

type InterviewRow = Selectable<DiscoveryInterviewsTable>;
type InvitationRecipient = { kind: "member" | "external"; actorId: string | null; email: string | null };
type ReminderTarget = InvitationRecipient & { scope: string | null };

function reminderScope(adapter: ReminderDeliveryAdapter | null | undefined): string | null {
  const scope = adapter?.reminderIdempotencyScope;
  return scope && scope.length <= 160 ? scope : null;
}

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

/**
 * Everything a respondent sees or a session depends on: the title and interviewer in the
 * greeting and consent card, the length limit, the privacy choices, and the topic order,
 * requiredness and questions. Purpose, goals and audience are organiser-side planning.
 */
function respondentFacing(draft: InterviewDraft): string {
  return JSON.stringify([draft.title, draft.interviewer, draft.privacy, draft.topics.map((t) => [t.id, t.title, t.required, t.questions])]);
}

export class InterviewService {
  private readonly now: () => Date;
  private readonly warn: (event: string, error: unknown) => void;
  /** Where the next reconciliation sweep continues (the last programme of a full batch), or null. */
  private reconcileAfter: string | null = null;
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
      // Sessions walk the question list by index, and an organiser who could change what one
      // respondent sees between two starts could tell their transcripts apart. Once anyone has
      // started, everything respondent-facing is frozen for all of the interview's cohorts.
      if (row.status !== "published" || respondentFacing(draftOf(row)) === respondentFacing(parsed)) return;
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
    const delivered = accepted.filter((outcome) => outcome === "accepted").length;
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

  /** Distinguish an explicit refusal from an adapter error after dispatch may have begun. */
  private async deliver(
    programmeId: string,
    interviewId: string,
    invitationId: string,
    person: InvitationRecipient,
    reminder: boolean,
    idempotencyKey?: string,
  ): Promise<DeliveryOutcome> {
    const controller = new AbortController();
    const delivery: InvitationDelivery = { reminder, ...(idempotencyKey && { idempotencyKey }), signal: controller.signal };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      let acknowledgement: Promise<DeliveryAcknowledgement>;
      if (person.kind === "member" && person.actorId && this.options.inbox) {
        acknowledgement = this.options.inbox.push({ ...delivery, kind: "discovery.interview_invite", actorId: person.actorId, programmeId, interviewId, invitationId });
      } else if (person.kind === "external" && person.email && this.options.mailer) {
        acknowledgement = this.options.mailer.sendInvite({ ...delivery, to: person.email, interviewId, invitationId });
      } else {
        return "not_delivered";
      }
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("discovery invitation delivery timed out"));
        }, this.options.deliveryTimeoutMs ?? DELIVERY_TIMEOUT_MS);
        timer.unref();
      });
      return (await Promise.race([acknowledgement, deadline])) ?? "accepted";
    } catch (error: unknown) {
      this.warn("discovery_invite_delivery_failed", error);
      return "unknown";
    } finally {
      clearTimeout(timer);
    }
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

  /** ≤2 reminders per person, ≥24 h apart, enforced in the UPDATE so concurrent clicks remind once. */
  async remind(programmeId: string, interviewId: string, invitationIds: string[]): Promise<RemindResult> {
    await this.row(programmeId, interviewId);
    await this.reconcileProgrammeReminders(programmeId, this.now());
    const candidates = await this.options.db.selectFrom("discovery_invitations as i")
      .innerJoin("discovery_participants as p", "p.id", "i.participant_id")
      .select(["i.id", "i.status", "i.progress", "i.remind_count", "i.last_reminded_at", "i.invited_at", "i.reminder_claim_id", "i.reminder_claimed_at", "i.reminder_claim_scope", "p.kind", "p.actor_id", "p.email_enc"])
      .where("i.interview_id", "=", interviewId).where("i.id", "in", invitationIds).execute();
    const byId = new Map(candidates.map((row) => [row.id, row]));
    const targets = new Map<string, ReminderTarget>();
    const skipped: RemindResult["skipped"] = [];
    let notDelivered = 0;
    let key: DiscoveryHostKey | null = null;
    const at = this.now();
    const leaseCutoff = new Date(at.getTime() - REMINDER_LEASE_MS);
    for (const id of new Set(invitationIds)) {
      const row = byId.get(id);
      if (!row) {
        skipped.push({ id, reason: "not_found" });
        continue;
      }
      const reason = remindEligibility({ status: row.status, progress: row.progress, remindCount: row.remind_count, lastRemindedAt: isoOrNull(row.last_reminded_at), invitedAt: iso(row.invited_at) }, at);
      if (reason !== "ok") {
        skipped.push({ id, reason });
        continue;
      }
      const scope = reminderScope(row.kind === "member" ? this.options.inbox : this.options.mailer);
      const leaseActive = row.reminder_claimed_at !== null && new Date(row.reminder_claimed_at) > leaseCutoff;
      if (row.reminder_claim_id && (leaseActive || !scope || scope !== row.reminder_claim_scope)) {
        skipped.push({ id, reason: leaseActive ? "in_flight" : "delivery_unknown" });
      } else if (row.kind === "member" && row.actor_id && this.options.inbox) {
        targets.set(id, { kind: "member", actorId: row.actor_id, email: null, scope });
      } else if (row.kind === "external" && row.email_enc && this.options.mailer) {
        key ??= await this.options.hostKey();
        try {
          targets.set(id, { kind: "external", actorId: null, email: key.decrypt(row.email_enc), scope });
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

    // At most the two delivery channels. Each group can reserve its batch with one UPDATE.
    const targetsByScope = new Map<string | null, string[]>();
    for (const [id, target] of targets) {
      const ids = targetsByScope.get(target.scope) ?? [];
      ids.push(id);
      targetsByScope.set(target.scope, ids);
    }
    const claimed = await this.options.db.transaction().execute(async (trx) => {
      await lockDiscoveryProgramme(trx, programmeId);
      return claimReminders(trx, interviewId, targetsByScope, at);
    });
    const claimedIds = new Set(claimed.map((row) => row.id));
    for (const id of targets.keys()) {
      if (!claimedIds.has(id)) skipped.push({ id, reason: "in_flight" });
    }
    if (!claimed.length) return { reminded: [], skipped, delivered: 0, notDelivered };

    // Adapter calls are outside the transaction. An idempotent retry uses the original key.
    const attempts = await Promise.all(claimed.map(async (claim) => {
      const target = targets.get(claim.id)!;
      const idempotencyKey = target.scope ? `${claim.id}:${claim.reminder_claim_id}` : undefined;
      const outcome = await this.deliver(programmeId, interviewId, claim.id, target, true, idempotencyKey);
      return { ...claim, outcome };
    }));
    const completedAt = this.now();
    const settled = await this.options.db.transaction().execute(async (trx) => {
      await lockDiscoveryProgramme(trx, programmeId);
      const result = await settleReminders(trx, attempts, at, completedAt);
      if (result.accepted.length) await appendDiscoveryEvent(trx, programmeId, "invitation.changed", { interviewId, reminded: result.accepted.length }, completedAt);
      return result;
    });
    for (const { id } of attempts) {
      if (settled.accepted.includes(id)) continue;
      if (settled.not_delivered.includes(id)) skipped.push({ id, reason: "delivery_failed" });
      else if (settled.unknown.includes(id)) skipped.push({ id, reason: "delivery_unknown" });
      else skipped.push({ id, reason: "in_flight" });
    }
    return { reminded: settled.accepted, skipped, delivered: settled.accepted.length, notDelivered: notDelivered + settled.not_delivered.length };
  }

  /** Settles the programme's reminder claims that no adapter can confirm (see reconcileReminders). */
  private reminderScopes(): ReminderScopes {
    return { member: reminderScope(this.options.inbox), external: reminderScope(this.options.mailer) };
  }

  private async reconcileProgrammeReminders(programmeId: string, at: Date): Promise<number> {
    const scopes = this.reminderScopes();
    return this.options.db.transaction().execute(async (trx) => {
      await lockDiscoveryProgramme(trx, programmeId);
      const interviews = await reconcileReminders(trx, programmeId, scopes, at);
      for (const interviewId of new Set(interviews)) {
        await appendDiscoveryEvent(trx, programmeId, "invitation.changed", { interviewId, reminded: interviews.filter((id) => id === interviewId).length }, at);
      }
      return interviews.length;
    });
  }

  /**
   * Hourly reconciliation path for unresolved reminder claims. Bounded per call.
   * Only programmes with a claim the sweep can act on are read, in programme ID order. A full
   * batch is continued after its last programme on the next sweep, and a short one starts the
   * next sweep from the beginning, so every such programme is reached within a round even when
   * one of them fails each time. A failure is reported and the sweep moves on.
   */
  async reconcileReminders(now: Date = this.now(), batch = 200): Promise<number> {
    const scopes = this.reminderScopes();
    let programmes = await reconcilableProgrammes(this.options.db, scopes, now, this.reconcileAfter, batch);
    if (!programmes.length && this.reconcileAfter !== null) programmes = await reconcilableProgrammes(this.options.db, scopes, now, null, batch);
    this.reconcileAfter = programmes.length === batch ? programmes.at(-1) ?? null : null;
    let settled = 0;
    for (const programmeId of programmes) {
      try {
        settled += await this.reconcileProgrammeReminders(programmeId, now);
      } catch (error: unknown) {
        this.warn("discovery_reminder_reconcile_failed", error);
      }
    }
    return settled;
  }

  /**
   * Overview source: done of invited, per team (R2 coverage), in one statement.
   * Completions follow the rule in SessionService.discloseCompletions: the total counts named
   * completions and hidden-name ones already counted in a group. A team row adds its counted
   * hidden-name completions only in whole multiples of ATTRIBUTION_K, so a row never moves by
   * one colleague. The total can therefore exceed the sum of the team rows.
   */
  async coverage(programmeId: string): Promise<{ done: number; invited: number; byTeam: Record<string, { invited: number; done: number }> }> {
    const rows = await this.options.db
      .selectFrom("discovery_invitations as i")
      .innerJoin("discovery_participants as p", "p.id", "i.participant_id")
      .select((eb) => [
        "p.team_label",
        eb.fn.countAll<string>().as("invited"),
        eb.fn.countAll<string>().filterWhere("i.status", "=", "done").as("named"),
        eb.fn.countAll<string>().filterWhere("i.status", "<>", "done").filterWhere("i.completion_counted_at", "is not", null).as("counted"),
      ])
      .where("i.programme_id", "=", programmeId)
      .groupBy("p.team_label")
      .execute();
    // Team labels are user text ("__proto__"): a prototype-free record holds only real teams.
    const byTeam: Record<string, { invited: number; done: number }> = Object.create(null);
    let invited = 0;
    let done = 0;
    for (const row of rows) {
      const counted = Number(row.counted);
      byTeam[row.team_label] = { invited: Number(row.invited), done: Number(row.named) + counted - (counted % ATTRIBUTION_K) };
      invited += Number(row.invited);
      done += Number(row.named) + counted;
    }
    return { done, invited, byTeam };
  }

  async countAll(programmeIds: string[]): Promise<number> {
    if (!programmeIds.length) return 0;
    const row = await this.options.db.selectFrom("discovery_interviews").select((eb) => eb.fn.countAll<string>().as("n")).where("programme_id", "in", programmeIds).where("status", "!=", "archived").executeTakeFirstOrThrow();
    return Number(row.n);
  }
}
