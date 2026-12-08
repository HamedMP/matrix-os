import { sql } from "kysely";
import { lockDiscoveryProgramme } from "./interview-service.js";
import {
  AnswerValueSchema,
  QUESTIONNAIRE_LIMITS,
  QUESTIONNAIRE_PEOPLE_LIMITS,
  QuestionnaireDraftSchema,
  QuestionnaireInviteBatchSchema,
  questionnaireRemindState,
  type AnswerValue,
  type BreakdownBy,
  type Question,
  type QuestionnaireBreakdown,
  type QuestionnaireInviteBatch,
  type QuestionnaireInviteResult,
  type QuestionnairePeople,
  type QuestionnairePerson,
  type QuestionnaireRemindResult,
} from "@matrix-os/contracts/discovery";
import type { DiscoveryDb, DiscoveryTrx } from "./database.js";
import { DiscoveryError } from "./errors.js";
import { appendDiscoveryEvent } from "./events.js";
import type { DiscoveryHostKey } from "./host-key.js";
import { newDiscoveryId } from "./ids.js";
import { summarise } from "./questionnaire-service.js";

/**
 * swarm-stub: questionnaire invites and reminders via the WS-4 inbox (members) and the
 * platform mailer / WS-16 mail send (outside people). Carries ids only. Absent, or a send
 * that throws, counts as not delivered; the invitation stays so Remind can try again.
 */
export interface QuestionnaireDeliveryPort {
  toMember(input: { actorId: string; programmeId: string; questionnaireId: string; invitationId: string; reminder: boolean }): Promise<void>;
  toEmail(input: { to: string; programmeId: string; questionnaireId: string; invitationId: string; reminder: boolean }): Promise<void>;
}

export interface ResponsesServiceOptions {
  db: DiscoveryDb;
  hostKey: () => Promise<DiscoveryHostKey>;
  delivery?: QuestionnaireDeliveryPort | null;
  now?: () => Date;
  warn?: (event: string, error: unknown) => void;
}

interface Recipient { invitationId: string; kind: "member" | "external"; actorId: string | null; email: string | null }

const iso = (value: Date | string) => new Date(value).toISOString();
const isoOrNull = (value: Date | string | null) => (value ? iso(value) : null);
const PEOPLE_MAX = QUESTIONNAIRE_PEOPLE_LIMITS.invitesPerProgrammeMax;

/** R16: who is asked, how far they are, reminders, and breakdowns that keep small groups hidden. */
export class ResponsesService {
  private readonly db: DiscoveryDb;
  private readonly now: () => Date;
  private readonly warn: (event: string, error: unknown) => void;
  constructor(private readonly options: ResponsesServiceOptions) {
    this.db = options.db;
    this.now = options.now ?? (() => new Date());
    this.warn = options.warn ?? ((event, error) => console.warn(`[discovery] ${event}`, error instanceof Error ? error.name : "UnknownError"));
  }

  private async questionnaire(programmeId: string, id: string): Promise<{ status: "draft" | "published" | "closed"; questions: Question[] }> {
    const row = await this.db.selectFrom("discovery_questionnaires").select(["status", "draft"]).where("id", "=", id).where("programme_id", "=", programmeId).executeTakeFirst();
    if (!row) throw new DiscoveryError("not_found");
    return { status: row.status, questions: QuestionnaireDraftSchema.parse(typeof row.draft === "string" ? JSON.parse(row.draft) : row.draft).questions };
  }

  /**
   * Adds people idempotently: participants are unique per programme (member actor or
   * email HMAC) and invitations per questionnaire, both `ON CONFLICT DO NOTHING`. The
   * programme row lock serialises the cap check (lock order: programme → questionnaire).
   */
  async invite(programmeId: string, questionnaireId: string, input: QuestionnaireInviteBatch): Promise<QuestionnaireInviteResult> {
    const batch = QuestionnaireInviteBatchSchema.parse(input);
    await this.questionnaire(programmeId, questionnaireId);
    const key = batch.people.some((person) => person.kind === "external") ? await this.options.hostKey() : null;
    const at = this.now();
    const prepared = batch.people.map((person) => {
      if (person.kind === "member") {
        return { kind: "member" as const, actorId: person.actorId, emailHmac: null, emailEnc: null, email: null, displayName: person.displayName, roleLabel: person.roleLabel, teamLabel: person.teamLabel };
      }
      const displayName = person.displayName?.trim() || person.email.split("@")[0]!.slice(0, 120);
      return { kind: "external" as const, actorId: null, emailHmac: key!.emailHmac(person.email), emailEnc: key!.encrypt(person.email), email: person.email, displayName, roleLabel: person.roleLabel, teamLabel: person.teamLabel };
    });
    const unique = [...new Map(prepared.map((person) => [person.actorId ?? person.emailHmac!, person])).values()];

    const created = await this.db.transaction().execute(async (trx): Promise<Recipient[]> => {
      await lockDiscoveryProgramme(trx, programmeId);
      // The status is read under the row lock: a close that commits first wins.
      const locked = await sql<{ status: string }>`SELECT status FROM discovery_questionnaires WHERE id = ${questionnaireId} FOR UPDATE`.execute(trx);
      if (locked.rows[0]?.status !== "published") throw new DiscoveryError("invalid_request");
      const participantIds = await this.ensureParticipants(trx, programmeId, unique, at);
      // Only rows this batch adds count against the cap, so a retried batch stays idempotent.
      const already = await trx.selectFrom("discovery_questionnaire_invitations").select((eb) => eb.fn.countAll<string>().as("n")).where("questionnaire_id", "=", questionnaireId).where("participant_id", "in", participantIds).executeTakeFirstOrThrow();
      const adding = unique.length - Number(already.n);
      const total = await trx.selectFrom("discovery_questionnaire_invitations").select((eb) => eb.fn.countAll<string>().as("n")).where("programme_id", "=", programmeId).executeTakeFirstOrThrow();
      if (adding > 0 && Number(total.n) + adding > QUESTIONNAIRE_PEOPLE_LIMITS.invitesPerProgrammeMax) throw new DiscoveryError("discovery_capacity");
      const inserted = await trx.insertInto("discovery_questionnaire_invitations")
        .values(unique.map((_, index) => ({
          id: newDiscoveryId("questionnaireInvitation"), programme_id: programmeId, questionnaire_id: questionnaireId, participant_id: participantIds[index]!,
          message: batch.message, remind_count: 0, last_reminded_at: null, invited_at: at, updated_at: at,
        })))
        .onConflict((oc) => oc.columns(["questionnaire_id", "participant_id"]).doNothing())
        .returning(["id", "participant_id"]).execute();
      if (inserted.length) await appendDiscoveryEvent(trx, programmeId, "invitation.changed", { questionnaireId, added: inserted.length }, at);
      return inserted.map((row) => {
        const person = unique[participantIds.indexOf(row.participant_id)]!;
        return { invitationId: row.id, kind: person.kind, actorId: person.actorId, email: person.email };
      });
    });
    // Delivery runs after commit; a failed send leaves the invitation in place for Remind.
    const delivered = await this.deliverAll(programmeId, questionnaireId, created, false);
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
      await trx.insertInto("discovery_participants")
        .values({
          id: newDiscoveryId("participant"), programme_id: programmeId, kind: person.kind, actor_id: person.actorId, email_hmac: person.emailHmac, email_enc: person.emailEnc,
          display_name: person.displayName, role_label: person.roleLabel, team_label: person.teamLabel, labels_revision: 1, created_at: at,
        })
        .onConflict((oc) => (person.actorId ? oc.columns(["programme_id", "actor_id"]).where("actor_id", "is not", null) : oc.columns(["programme_id", "email_hmac"]).where("email_hmac", "is not", null)).doNothing())
        .execute();
      const row = await trx.selectFrom("discovery_participants").select("id").where("programme_id", "=", programmeId)
        .where(person.actorId ? "actor_id" : "email_hmac", "=", (person.actorId ?? person.emailHmac)!).executeTakeFirstOrThrow();
      ids.push(row.id);
    }
    return ids;
  }

  /** How many messages a configured channel accepted. No channel, no address or a failed send is "not delivered". */
  private async deliverAll(programmeId: string, questionnaireId: string, recipients: Recipient[], reminder: boolean): Promise<number> {
    const delivery = this.options.delivery;
    if (!delivery || !recipients.length) return 0;
    const results = await Promise.all(recipients.map(async (person) => {
      try {
        if (person.kind === "member" && person.actorId) {
          await delivery.toMember({ actorId: person.actorId, programmeId, questionnaireId, invitationId: person.invitationId, reminder });
          return true;
        }
        if (person.kind === "external" && person.email) {
          await delivery.toEmail({ to: person.email, programmeId, questionnaireId, invitationId: person.invitationId, reminder });
          return true;
        }
        return false;
      } catch (error: unknown) {
        this.warn("discovery_questionnaire_delivery_failed", error);
        return false;
      }
    }));
    return results.filter(Boolean).length;
  }

  /** The organiser's list: name, labels, status and "n of m answered". Never an answer. */
  async people(programmeId: string, questionnaireId: string): Promise<QuestionnairePeople> {
    const questionnaire = await this.questionnaire(programmeId, questionnaireId);
    const total = questionnaire.questions.length;
    const [invited, responses] = await Promise.all([
      this.db.selectFrom("discovery_questionnaire_invitations as i").innerJoin("discovery_participants as p", "p.id", "i.participant_id")
        .select(["i.id", "i.participant_id", "i.remind_count", "i.last_reminded_at", "i.invited_at", "p.kind", "p.display_name", "p.role_label", "p.team_label"])
        .where("i.questionnaire_id", "=", questionnaireId).where("i.programme_id", "=", programmeId).limit(PEOPLE_MAX).execute(),
      this.db.selectFrom("discovery_questionnaire_responses as r").innerJoin("discovery_participants as p", "p.id", "r.participant_id")
        .select(["r.id", "r.participant_id", "r.submitted_at", "p.kind", "p.display_name", "p.role_label", "p.team_label"])
        .where("r.questionnaire_id", "=", questionnaireId).where("r.programme_id", "=", programmeId).limit(PEOPLE_MAX).execute(),
    ]);
    const answered = new Map<string, number>();
    if (responses.length) {
      const rows = await this.db.selectFrom("discovery_questionnaire_answers").select(["response_id", (eb) => eb.fn.countAll<string>().as("n")])
        .where("response_id", "in", responses.map((r) => r.id)).groupBy("response_id").execute();
      for (const row of rows) answered.set(row.response_id, Number(row.n));
    }
    const responseBy = new Map(responses.map((r) => [r.participant_id, r]));
    const invitedBy = new Map(invited.map((i) => [i.participant_id, i]));
    const at = this.now();
    const counts = { not_started: 0, in_progress: 0, done: 0 };
    const items = [...new Set([...invitedBy.keys(), ...responseBy.keys()])].map((participantId): QuestionnairePerson => {
      const invitation = invitedBy.get(participantId);
      const response = responseBy.get(participantId);
      const who = (invitation ?? response)!;
      const count = response ? answered.get(response.id) ?? 0 : 0;
      const status = response?.submitted_at ? "done" : count > 0 ? "in_progress" : "not_started";
      counts[status] += 1;
      const invitedAt = isoOrNull(invitation?.invited_at ?? null);
      const lastRemindedAt = isoOrNull(invitation?.last_reminded_at ?? null);
      const remindCount = invitation?.remind_count ?? 0;
      return {
        participantId, invitationId: invitation?.id ?? null, kind: who.kind, displayName: who.display_name, roleLabel: who.role_label, teamLabel: who.team_label,
        status, answered: count, total, remindCount, invitedAt, lastRemindedAt,
        remind: questionnaireRemindState({ invited: Boolean(invitation), done: status === "done", open: questionnaire.status === "published", remindCount, lastRemindedAt, invitedAt }, at),
      };
    });
    items.sort((a, b) => a.displayName.localeCompare(b.displayName) || a.participantId.localeCompare(b.participantId));
    return { items, counts };
  }

  /** ≤2 reminders per person, ≥24 h apart, enforced in the UPDATE so concurrent clicks remind once. */
  async remind(programmeId: string, questionnaireId: string, invitationIds: string[]): Promise<QuestionnaireRemindResult> {
    const questionnaire = await this.questionnaire(programmeId, questionnaireId);
    const ids = [...new Set(invitationIds)];
    // Prepare what sending needs before claiming any reminder: if the key cannot load, nothing is spent.
    const external = this.options.delivery
      ? await this.db.selectFrom("discovery_questionnaire_invitations as i").innerJoin("discovery_participants as p", "p.id", "i.participant_id")
        .select("i.id").where("i.questionnaire_id", "=", questionnaireId).where("i.id", "in", ids).where("p.email_enc", "is not", null).limit(1).executeTakeFirst()
      : undefined;
    const key = external ? await this.options.hostKey() : null;
    const at = this.now();
    const cutoff = new Date(at.getTime() - QUESTIONNAIRE_PEOPLE_LIMITS.remindMinGapMs);
    const reminded = await this.db.transaction().execute(async (trx) => {
      // Submit holds the response row lock: waiting for it here means the UPDATE below (a new
      // READ COMMITTED statement) sees a submit that committed first and skips that person.
      await trx.selectFrom("discovery_questionnaire_responses as r").select("r.id").where("r.questionnaire_id", "=", questionnaireId)
        .where("r.participant_id", "in", (eb) => eb.selectFrom("discovery_questionnaire_invitations as i").select("i.participant_id").where("i.questionnaire_id", "=", questionnaireId).where("i.id", "in", ids))
        .orderBy("r.id").forUpdate().execute();
      const rows = await trx.updateTable("discovery_questionnaire_invitations as i")
        .set((eb) => ({ remind_count: eb("i.remind_count", "+", 1) as never, last_reminded_at: at, updated_at: at }))
        .where("i.questionnaire_id", "=", questionnaireId).where("i.programme_id", "=", programmeId).where("i.id", "in", ids)
        .where("i.remind_count", "<", QUESTIONNAIRE_PEOPLE_LIMITS.remindMaxPerPerson)
        .where((eb) => eb.or([eb.and([eb("i.last_reminded_at", "is", null), eb("i.invited_at", "<=", cutoff)]), eb("i.last_reminded_at", "<=", cutoff)]))
        .where((eb) => eb.exists(eb.selectFrom("discovery_questionnaires as q").select("q.id").whereRef("q.id", "=", "i.questionnaire_id").where("q.status", "=", "published")))
        .where((eb) => eb.not(eb.exists(eb.selectFrom("discovery_questionnaire_responses as r").select("r.id")
          .whereRef("r.questionnaire_id", "=", "i.questionnaire_id").whereRef("r.participant_id", "=", "i.participant_id").where("r.submitted_at", "is not", null))))
        .returning(["i.id", "i.participant_id"]).execute();
      if (rows.length) await appendDiscoveryEvent(trx, programmeId, "invitation.changed", { questionnaireId, reminded: rows.length }, at);
      return rows;
    });
    const remindedIds = new Set(reminded.map((row) => row.id));
    const others = ids.filter((id) => !remindedIds.has(id));
    const current = others.length
      ? await this.db.selectFrom("discovery_questionnaire_invitations as i")
        .leftJoin("discovery_questionnaire_responses as r", (join) => join.onRef("r.questionnaire_id", "=", "i.questionnaire_id").onRef("r.participant_id", "=", "i.participant_id"))
        .select(["i.id", "i.remind_count", "i.last_reminded_at", "i.invited_at", "r.submitted_at"])
        .where("i.questionnaire_id", "=", questionnaireId).where("i.programme_id", "=", programmeId).where("i.id", "in", others).execute()
      : [];
    const byId = new Map(current.map((row) => [row.id, row]));
    const skipped = others.map((id) => {
      const row = byId.get(id);
      if (!row) return { id, reason: "not_found" as const };
      const state = questionnaireRemindState({ invited: true, done: Boolean(row.submitted_at), open: questionnaire.status === "published", remindCount: row.remind_count, lastRemindedAt: isoOrNull(row.last_reminded_at), invitedAt: iso(row.invited_at) }, at);
      // "ok" here means another click claimed this reminder a moment ago.
      return { id, reason: state === "limit" || state === "not_open" ? state : ("too_soon" as const) };
    });
    let delivered = 0;
    if (reminded.length && this.options.delivery) {
      const people = await this.db.selectFrom("discovery_participants").select(["id", "kind", "actor_id", "email_enc"]).where("id", "in", reminded.map((row) => row.participant_id)).execute();
      const byParticipant = new Map(people.map((person) => [person.id, person]));
      delivered = await this.deliverAll(programmeId, questionnaireId, reminded.flatMap((row): Recipient[] => {
        const person = byParticipant.get(row.participant_id);
        if (!person) return [];
        let email: string | null = null;
        if (person.email_enc && key) {
          try {
            email = key.decrypt(person.email_enc);
          } catch (error: unknown) {
            this.warn("discovery_email_decrypt_failed", error);
          }
        }
        return [{ invitationId: row.id, kind: person.kind, actorId: person.actor_id, email }];
      }), true);
    }
    return { reminded: ids.filter((id) => remindedIds.has(id)), skipped, delivered, notDelivered: reminded.length - delivered };
  }

  /**
   * Summaries per team or role over submitted responses (R12 k=3). Groups under 3 are
   * withheld; if the withheld people together are fewer than 3, the smallest remaining
   * group goes too, so the hidden answers cannot be found by subtracting from the total.
   */
  async breakdown(programmeId: string, questionnaireId: string, by: BreakdownBy): Promise<QuestionnaireBreakdown> {
    const { questions } = await this.questionnaire(programmeId, questionnaireId);
    const k = QUESTIONNAIRE_LIMITS.breakdownMin;
    const people = await this.db.selectFrom("discovery_questionnaire_responses as r").innerJoin("discovery_participants as p", "p.id", "r.participant_id")
      .select(["r.id", "p.role_label", "p.team_label"])
      .where("r.questionnaire_id", "=", questionnaireId).where("r.programme_id", "=", programmeId).where("r.submitted_at", "is not", null).limit(PEOPLE_MAX).execute();
    const groups = new Map<string, string[]>();
    for (const person of people) {
      const label = (by === "team" ? person.team_label : person.role_label).trim();
      groups.set(label, [...(groups.get(label) ?? []), person.id]);
    }
    const sized = [...groups.entries()].map(([label, ids]) => ({ label, ids })).sort((a, b) => a.ids.length - b.ids.length || a.label.localeCompare(b.label));
    const shown = sized.filter((group) => group.ids.length >= k);
    const hiddenPeople = people.length - shown.reduce((sum, group) => sum + group.ids.length, 0);
    if (hiddenPeople > 0 && hiddenPeople < k) shown.shift();
    const shownIds = shown.flatMap((group) => group.ids);
    const answers = shownIds.length
      ? await this.db.selectFrom("discovery_questionnaire_answers").select(["response_id", "question_id", "answer"]).where("response_id", "in", shownIds).execute()
      : [];
    const byResponse = new Map<string, Array<{ questionId: string; answer: AnswerValue }>>();
    for (const row of answers) {
      const answer = AnswerValueSchema.parse(typeof row.answer === "string" ? JSON.parse(row.answer) : row.answer);
      byResponse.set(row.response_id, [...(byResponse.get(row.response_id) ?? []), { questionId: row.question_id, answer }]);
    }
    return {
      by,
      minGroupSize: k,
      groups: shown.sort((a, b) => a.label.localeCompare(b.label)).map((group) => {
        const mine = group.ids.flatMap((id) => byResponse.get(id) ?? []);
        return { label: group.label, respondents: group.ids.length, summaries: questions.map((q) => summarise(q, mine.filter((a) => a.questionId === q.id).map((a) => a.answer))) };
      }),
      withheldGroups: sized.length - shown.length,
    };
  }
}
