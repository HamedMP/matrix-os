import { createHash } from "node:crypto";
import { sql } from "kysely";
import { lockDiscoveryProgramme } from "./interview-service.js";
import {
  CONSENT_POLICY_VERSION,
  DEFAULT_DISCOVERY_SETTINGS,
  DiscoverySettingsSchema,
  NAME_REVEAL_EXPIRY_DAYS,
  type DiscoverySettings,
  type MyNameRequest,
  type ParticipantRow,
  type PrivacyOverview,
} from "@matrix-os/contracts/discovery";
import type { AnalysisService } from "./analysis-service.js";
import type { DiscoveryDb, DiscoveryTrx } from "./database.js";
import { DiscoveryError } from "./errors.js";
import { appendDiscoveryEvent } from "./events.js";
import { newDiscoveryId } from "./ids.js";

export interface PrivacyServiceOptions {
  db: DiscoveryDb;
  ownerId: string;
  analysis: AnalysisService;
  dataLocation: string;
  now?: () => Date;
}

const iso = (value: Date | string) => new Date(value).toISOString();
const PARTICIPANT_PREFIX = "participant:";

/**
 * Privacy, consent and people (spec 2790 R12, R38b, R39, R43). Erase and withdraw
 * delete a person's sessions (transcripts, analyses and evidence cascade), their
 * name requests and invitations, and recount every affected interview's findings
 * in the same transaction. The consent record is append-only and is kept.
 */
export class PrivacyService {
  private readonly now: () => Date;
  constructor(private readonly options: PrivacyServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  async settings(): Promise<DiscoverySettings> {
    const row = await this.options.db.selectFrom("discovery_settings").selectAll().where("owner_id", "=", this.options.ownerId).where("id", "=", 1).executeTakeFirst();
    if (!row) return { revision: 1, ...DEFAULT_DISCOVERY_SETTINGS };
    const value = typeof row.value === "string" ? JSON.parse(row.value) : row.value;
    return DiscoverySettingsSchema.parse({ ...DEFAULT_DISCOVERY_SETTINGS, ...value, revision: Number(row.revision) });
  }

  /** Revision-checked; the first save inserts at revision 1 → 2 via ON CONFLICT. */
  async updateSettings(baseRevision: number, next: Omit<DiscoverySettings, "revision">): Promise<DiscoverySettings> {
    const value = JSON.stringify(DiscoverySettingsSchema.omit({ revision: true }).parse(next));
    const at = this.now();
    const updated = await this.options.db.transaction().execute(async (trx) => {
      if (baseRevision === 1) {
        const inserted = await trx.insertInto("discovery_settings").values({ id: 1, owner_id: this.options.ownerId, value, revision: 2, updated_at: at })
          .onConflict((oc) => oc.columns(["owner_id", "id"]).doNothing()).returning("revision").executeTakeFirst();
        if (inserted) return true;
      }
      const row = await trx.updateTable("discovery_settings")
        .set((eb) => ({ value, revision: eb("revision", "+", 1) as never, updated_at: at }))
        .where("owner_id", "=", this.options.ownerId).where("id", "=", 1).where("revision", "=", String(baseRevision))
        .returning("revision").executeTakeFirst();
      return Boolean(row);
    });
    if (!updated) throw new DiscoveryError("revision_conflict", { current: await this.settings() });
    return this.settings();
  }

  async overview(): Promise<PrivacyOverview> {
    const counts = await this.options.db.selectFrom("discovery_consents as c")
      .innerJoin("discovery_programmes as p", "p.id", "c.programme_id")
      .select(["c.decision", (eb) => eb.fn.countAll<string>().as("n")])
      .where("p.owner_id", "=", this.options.ownerId)
      .groupBy("c.decision").execute();
    const consents = { agreed: 0, declined: 0, withdrawn: 0 };
    for (const row of counts) consents[row.decision] = Number(row.n);
    return { settings: await this.settings(), consents, dataLocation: this.options.dataLocation };
  }

  async participants(programmeId: string): Promise<ParticipantRow[]> {
    const rows = await this.options.db.selectFrom("discovery_participants as p")
      .leftJoin("discovery_interview_sessions as s", (join) => join.onRef("s.participant_id", "=", "p.id").on("s.state", "=", "shared"))
      .select(["p.id", "p.kind", "p.display_name", "p.role_label", "p.team_label", "p.labels_revision", (eb) => eb.fn.count<string>("s.id").as("shared")])
      .where("p.programme_id", "=", programmeId)
      .groupBy(["p.id", "p.kind", "p.display_name", "p.role_label", "p.team_label", "p.labels_revision"])
      .orderBy("p.team_label").orderBy("p.role_label").orderBy("p.id")
      .limit(5_000).execute();
    return rows.map((r) => ({ id: r.id, kind: r.kind, displayName: r.display_name, roleLabel: r.role_label, teamLabel: r.team_label, labelsRevision: Number(r.labels_revision), shared: Number(r.shared) }));
  }

  /** R38b: a label edit is revision-checked; attribution on shared findings follows at read time. */
  async updateLabels(programmeId: string, participantId: string, baseRevision: number, labels: { roleLabel: string; teamLabel: string }): Promise<ParticipantRow> {
    const at = this.now();
    const ok = await this.options.db.transaction().execute(async (trx) => {
      const row = await trx.updateTable("discovery_participants")
        .set((eb) => ({ role_label: labels.roleLabel, team_label: labels.teamLabel, labels_revision: eb("labels_revision", "+", 1) as never }))
        .where("id", "=", participantId).where("programme_id", "=", programmeId).where("labels_revision", "=", String(baseRevision))
        .returning("id").executeTakeFirst();
      if (!row) return false;
      await appendDiscoveryEvent(trx, programmeId, "finding.upserted", { participantId, labels: "changed" }, at);
      return true;
    });
    if (!ok) {
      const exists = (await this.participants(programmeId)).find((p) => p.id === participantId);
      throw exists ? new DiscoveryError("revision_conflict", { current: exists }) : new DiscoveryError("not_found");
    }
    return (await this.participants(programmeId)).find((p) => p.id === participantId)!;
  }

  /** Deletes a person's content in one programme and recounts the interviews they touched. */
  private async eraseContent(trx: DiscoveryTrx, programmeId: string, participantId: string, at: Date): Promise<string[]> {
    await lockDiscoveryProgramme(trx, programmeId);
    const sessions = await trx.selectFrom("discovery_interview_sessions").select(["id", "interview_id"]).where("participant_id", "=", participantId).where("programme_id", "=", programmeId).execute();
    const interviews = [...new Set(sessions.map((s) => s.interview_id))];
    await trx.deleteFrom("discovery_jobs").where("kind", "=", "analyze_session").where("target", "in", sessions.length ? sessions.map((s) => s.id) : ["dss_none"]).execute();
    await trx.deleteFrom("discovery_interview_sessions").where("participant_id", "=", participantId).where("programme_id", "=", programmeId).execute();
    await trx.deleteFrom("discovery_name_reveals").where("participant_id", "=", participantId).where("programme_id", "=", programmeId).execute();
    await trx.deleteFrom("discovery_invitations").where("participant_id", "=", participantId).where("programme_id", "=", programmeId).execute();
    await trx.deleteFrom("discovery_questionnaire_responses").where("participant_id", "=", participantId).where("programme_id", "=", programmeId).execute();
    await trx.deleteFrom("discovery_questionnaire_invitations").where("participant_id", "=", participantId).where("programme_id", "=", programmeId).execute();
    for (const interviewId of interviews) await this.options.analysis.recount(trx, programmeId, interviewId);
    await appendDiscoveryEvent(trx, programmeId, "finding.upserted", { participantId, erased: interviews.length }, at);
    return interviews;
  }

  /** R39 erase (admin): not undoable; the typed confirmation is checked at the route. */
  async erase(programmeId: string, participantId: string): Promise<{ interviews: number }> {
    const at = this.now();
    const exists = await this.options.db.selectFrom("discovery_participants").select("id").where("id", "=", participantId).where("programme_id", "=", programmeId).executeTakeFirst();
    if (!exists) throw new DiscoveryError("not_found");
    const interviews = await this.options.db.transaction().execute((trx) => this.eraseContent(trx, programmeId, participantId, at));
    return { interviews: interviews.length };
  }

  private async participantOf(respondentKey: string, programmeId: string): Promise<string> {
    const query = this.options.db.selectFrom("discovery_participants").select("id").where("programme_id", "=", programmeId);
    const row = respondentKey.startsWith(PARTICIPANT_PREFIX)
      ? await query.where("id", "=", respondentKey.slice(PARTICIPANT_PREFIX.length)).executeTakeFirst()
      : await query.where("actor_id", "=", respondentKey).executeTakeFirst();
    if (!row) throw new DiscoveryError("not_found");
    return row.id;
  }

  /** R43 withdraw (the person): a `withdrawn` consent row, then the same erase, in one transaction. */
  async withdraw(programmeId: string, respondentKey: string, channel: "matrix" | "public_link"): Promise<void> {
    const participantId = await this.participantOf(respondentKey, programmeId);
    const at = this.now();
    await this.options.db.transaction().execute(async (trx) => {
      await trx.insertInto("discovery_consents").values({
        programme_id: programmeId, participant_id: participantId, subject: programmeId, decision: "withdrawn",
        policy_version: CONSENT_POLICY_VERSION, text_sha256: createHash("sha256").update(`withdraw:${programmeId}`).digest("hex"), channel, at,
      }).execute();
      await this.eraseContent(trx, programmeId, participantId, at);
    });
  }

  /** R12 "Ask to show name": one request per person whose quote backs the finding (and who kept it hidden). */
  async askName(programmeId: string, findingId: string, actorId: string, reason: string): Promise<{ asked: number }> {
    const finding = await this.options.db.selectFrom("discovery_findings").select(["key", "interview_id"]).where("id", "=", findingId).where("programme_id", "=", programmeId).executeTakeFirst();
    if (!finding) throw new DiscoveryError("not_found");
    const people = await this.options.db.selectFrom("discovery_evidence as e")
      .innerJoin("discovery_interview_sessions as s", "s.id", "e.session_id")
      .select("s.participant_id").distinct()
      .where("e.finding_id", "=", findingId).where("s.show_name", "=", false).execute();
    if (!people.length) return { asked: 0 };
    const at = this.now();
    const expires = new Date(at.getTime() + NAME_REVEAL_EXPIRY_DAYS * 24 * 60 * 60_000);
    const inserted = await this.options.db.transaction().execute(async (trx) => {
      const rows = await trx.insertInto("discovery_name_reveals").values(people.map((p) => ({
        id: newDiscoveryId("nameReveal"), programme_id: programmeId, finding_key: finding.key, interview_id: finding.interview_id, participant_id: p.participant_id,
        reason, status: "asked" as const, asked_by: actorId, asked_at: at, decided_at: null, expires_at: expires, revision: 1,
      }))).onConflict((oc) => oc.columns(["interview_id", "finding_key", "participant_id"]).doNothing()).returning("id").execute();
      if (rows.length) await appendDiscoveryEvent(trx, programmeId, "name_reveal.changed", { findingId, asked: rows.length }, at);
      return rows.length;
    });
    return { asked: inserted };
  }

  async nameSummary(programmeId: string, interviewId: string): Promise<Array<{ findingId: string; asked: number; revealed: number; declined: number }>> {
    const findings = await this.options.db.selectFrom("discovery_findings").select(["id", "key"]).where("interview_id", "=", interviewId).where("programme_id", "=", programmeId).execute();
    if (!findings.length) return [];
    const rows = await this.options.db.selectFrom("discovery_name_reveals").select(["finding_key", "status", (eb) => eb.fn.countAll<string>().as("n")])
      .where("interview_id", "=", interviewId).groupBy(["finding_key", "status"]).execute();
    return findings.map((f) => {
      const of = (status: string) => Number(rows.find((r) => r.finding_key === f.key && r.status === status)?.n ?? 0);
      return { findingId: f.id, asked: of("asked"), revealed: of("revealed"), declined: of("declined") };
    }).filter((s) => s.asked + s.revealed + s.declined > 0);
  }

  async myNameRequests(respondentKey: string): Promise<MyNameRequest[]> {
    const participants = respondentKey.startsWith(PARTICIPANT_PREFIX)
      ? [respondentKey.slice(PARTICIPANT_PREFIX.length)]
      : (await this.options.db.selectFrom("discovery_participants").select("id").where("actor_id", "=", respondentKey).execute()).map((r) => r.id);
    if (!participants.length) return [];
    const rows = await this.options.db.selectFrom("discovery_name_reveals as r")
      .innerJoin("discovery_interviews as i", "i.id", "r.interview_id")
      .leftJoin("discovery_findings as f", (join) => join.onRef("f.interview_id", "=", "r.interview_id").onRef("f.key", "=", "r.finding_key"))
      .select(["r.id", "r.status", "r.reason", "r.asked_at", "i.draft", "f.statement"])
      .where("r.participant_id", "in", participants)
      .orderBy("r.asked_at", "desc").limit(200).execute();
    return rows.map((r) => {
      const draft = (typeof r.draft === "string" ? JSON.parse(r.draft) : r.draft) as { title?: string };
      return { id: r.id, status: r.status, reason: r.reason, statement: r.statement ?? "A finding that has since changed", interviewTitle: (draft.title ?? "").slice(0, 120), askedAt: iso(r.asked_at) };
    });
  }

  /**
   * The person decides (78.7c). Applied exactly once from `asked` (a double click cannot
   * reveal twice); a later change of mind is a separate, explicit flip between the two outcomes.
   */
  async decideName(respondentKey: string, requestId: string, decision: "revealed" | "declined"): Promise<void> {
    const at = this.now();
    const participants = respondentKey.startsWith(PARTICIPANT_PREFIX)
      ? [respondentKey.slice(PARTICIPANT_PREFIX.length)]
      : (await this.options.db.selectFrom("discovery_participants").select("id").where("actor_id", "=", respondentKey).execute()).map((r) => r.id);
    if (!participants.length) throw new DiscoveryError("not_found");
    const row = await this.options.db.updateTable("discovery_name_reveals")
      .set((eb) => ({ status: decision, decided_at: at, revision: eb("revision", "+", 1) as never }))
      .where("id", "=", requestId).where("participant_id", "in", participants)
      .where("status", "!=", decision)
      .returning(["programme_id", "status"]).executeTakeFirst();
    if (!row) {
      const exists = await this.options.db.selectFrom("discovery_name_reveals").select("status").where("id", "=", requestId).where("participant_id", "in", participants).executeTakeFirst();
      if (!exists) throw new DiscoveryError("not_found");
      return;
    }
    await this.options.db.transaction().execute((trx) => appendDiscoveryEvent(trx, row.programme_id, "name_reveal.changed", { status: row.status }, at));
  }

  /** Revealed names for an interview's findings: key|participant → display name. */
  async revealed(interviewId: string): Promise<Map<string, string>> {
    const rows = await this.options.db.selectFrom("discovery_name_reveals as r")
      .innerJoin("discovery_participants as p", "p.id", "r.participant_id")
      .select(["r.finding_key", "r.participant_id", "p.display_name", "p.team_label"])
      .where("r.interview_id", "=", interviewId).where("r.status", "=", "revealed").execute();
    return new Map(rows.map((r) => [`${r.finding_key}|${r.participant_id}`, r.team_label ? `${r.display_name}, ${r.team_label}` : r.display_name]));
  }
}
