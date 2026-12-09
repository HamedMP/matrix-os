import {
  applySignals,
  defaultInterviewDraft,
  InterviewDraftSchema,
  MATURITY_AREA_LABELS,
  MATURITY_AREAS,
  NOT_SURE,
  overallMaturity,
  PLAYBOOK_AREAS,
  ReadinessAnswerSchema,
  scoreReadiness,
  type Maturity,
  type MaturityArea,
  type MaturityScores,
  type Playbook,
  type Readiness,
  type ReadinessAnswer,
} from "@matrix-os/contracts/discovery";
import { z } from "zod/v4";
import { PLAYBOOKS_CATALOGUE, READINESS_QUESTIONS } from "./catalog/adoption-catalog.js";
import type { DiscoveryDb } from "./database.js";
import { DiscoveryError } from "./errors.js";
import { appendDiscoveryEvent } from "./events.js";
import type { InterviewService } from "./interview-service.js";

const AnswersSchema = z.record(z.string(), ReadinessAnswerSchema);
const NEXT_ACTIONS: Record<MaturityArea, string> = {
  strategy: "Write down two or three outcomes this programme should change, with an owner each",
  data: "Connect the event log of one core process so the map shows measured steps",
  technology: "List the systems each process touches and which ones have an API",
  people: "Pick an AI champion in each team and run the 'Bring the team along' playbook",
  governance: "Publish a one-page AI use policy (see the playbook)",
  adoption: "Run a two-week pilot on the top quick win",
};

/** Readiness (R29), maturity (R31) and playbooks (R30) for one programme. */
export class AdoptionService {
  private readonly now: () => Date;
  constructor(private readonly db: DiscoveryDb, private readonly interviews: InterviewService, private readonly signals: (programmeId: string) => Promise<{ connectedLog: boolean; liveAutomations: number }> = async () => ({ connectedLog: false, liveAutomations: 0 }), now?: () => Date) {
    this.now = now ?? (() => new Date());
  }

  async readiness(programmeId: string): Promise<Readiness> {
    const row = await this.db.selectFrom("discovery_assessments").selectAll().where("programme_id", "=", programmeId).executeTakeFirst();
    const answers = row ? AnswersSchema.parse(typeof row.answers === "string" ? JSON.parse(row.answers) : row.answers) : {};
    return { questions: [...READINESS_QUESTIONS], answers, revision: row ? Number(row.revision) : 1, finishedAt: row?.finished_at ? new Date(row.finished_at).toISOString() : null };
  }

  /** Save and finish later (R29). Finishing records a maturity snapshot in the same transaction. Revision-checked. */
  async save(programmeId: string, baseRevision: number, input: Record<string, ReadinessAnswer>, finish: boolean): Promise<Readiness> {
    const answers: Record<string, ReadinessAnswer> = {};
    for (const q of READINESS_QUESTIONS) {
      const a = input[q.id];
      if (!a) continue;
      if (a !== NOT_SURE && (a.some((v) => !q.options.some((o) => o.value === v)) || (q.type === "single" && a.length !== 1))) throw new DiscoveryError("invalid_request");
      answers[q.id] = a;
    }
    const before = await this.readiness(programmeId);
    const at = this.now();
    const ok = await this.db.transaction().execute(async (trx) => {
      if (baseRevision === 1 && !before.finishedAt && before.revision === 1) {
        const inserted = await trx.insertInto("discovery_assessments").values({ programme_id: programmeId, answers: JSON.stringify(answers), revision: 2, finished_at: finish ? at : null, updated_at: at })
          .onConflict((oc) => oc.column("programme_id").doNothing()).returning("revision").executeTakeFirst();
        if (inserted) return true;
      }
      const row = await trx.updateTable("discovery_assessments")
        .set((eb) => ({ answers: JSON.stringify(answers), revision: eb("revision", "+", 1) as never, updated_at: at, ...(finish ? { finished_at: at } : {}) }))
        .where("programme_id", "=", programmeId).where("revision", "=", String(baseRevision)).returning("revision").executeTakeFirst();
      return Boolean(row);
    });
    if (!ok) throw new DiscoveryError("revision_conflict", { current: await this.readiness(programmeId) });
    if (finish) await this.snapshot(programmeId, answers, at);
    await this.askTheTeam(programmeId, answers, before.answers);
    return this.readiness(programmeId);
  }

  /** "Not sure · Tully will ask the team": each new not-sure question becomes an optional topic on the next draft interview. */
  private async askTheTeam(programmeId: string, answers: Record<string, ReadinessAnswer>, previous: Record<string, ReadinessAnswer>): Promise<void> {
    const fresh = READINESS_QUESTIONS.filter((q) => answers[q.id] === NOT_SURE && previous[q.id] !== NOT_SURE);
    if (!fresh.length) return;
    const drafts = (await this.interviews.list(programmeId)).filter((i) => i.status === "draft");
    const target = drafts[0];
    const toTopic = (q: (typeof READINESS_QUESTIONS)[number]) => ({ id: `ready-${q.id}`.slice(0, 32).replace(/_/g, "-"), title: q.question.slice(0, 120), required: false, questions: [q.question.slice(0, 300)] });
    if (!target) {
      const draft = { ...defaultInterviewDraft([]), title: "Readiness follow-ups", goals: ["Answer the readiness questions we were not sure about"], topics: fresh.slice(0, 12).map(toTopic) };
      await this.interviews.create(programmeId, "discover-readiness", InterviewDraftSchema.parse(draft));
      return;
    }
    const existing = new Set(target.draft.topics.map((t) => t.id));
    const topics = [...target.draft.topics, ...fresh.map(toTopic).filter((t) => !existing.has(t.id))].slice(0, 12);
    if (topics.length !== target.draft.topics.length) await this.interviews.update(programmeId, target.id, target.revision, { ...target.draft, topics });
  }

  private async snapshot(programmeId: string, answers: Record<string, ReadinessAnswer>, at: Date): Promise<void> {
    const computed = await this.compute(programmeId, answers);
    if (!computed) return;
    await this.db.transaction().execute(async (trx) => {
      await trx.insertInto("discovery_maturity_snapshots").values({ programme_id: programmeId, scores: JSON.stringify(computed.scores), overall: computed.overall, level: computed.level, at }).execute();
      await appendDiscoveryEvent(trx, programmeId, "programme.updated", { maturityLevel: computed.level }, at);
    });
  }

  private async compute(programmeId: string, answers: Record<string, ReadinessAnswer>) {
    const base = scoreReadiness(READINESS_QUESTIONS, answers);
    if (!base) return null;
    const live = await this.signals(programmeId);
    const policy = answers.ai_policy;
    const { scores, applied } = applySignals(base, { ...live, hasAiPolicy: Array.isArray(policy) && policy.includes("published") });
    return { scores, applied, ...overallMaturity(scores) };
  }

  /** R31: 6 areas × 5 levels; nothing is shown until there is an answer (no invented score). */
  async maturity(programmeId: string): Promise<Maturity> {
    const readiness = await this.readiness(programmeId);
    const computed = await this.compute(programmeId, readiness.answers);
    const history = await this.db.selectFrom("discovery_maturity_snapshots").select(["overall", "level", "at"]).where("programme_id", "=", programmeId).orderBy("at", "asc").limit(50).execute();
    const weakest = computed ? [...MATURITY_AREAS].sort((a, b) => computed.scores[a] - computed.scores[b]).slice(0, 3) : [];
    return {
      scores: computed?.scores ?? null,
      overall: computed?.overall ?? null,
      level: computed?.level ?? null,
      signals: computed?.applied ?? [],
      history: history.map((h) => ({ at: new Date(h.at).toISOString(), overall: Number(h.overall), level: h.level })),
      nextActions: weakest.map((a) => `${MATURITY_AREA_LABELS[a]}: ${NEXT_ACTIONS[a]}`),
    };
  }

  /** R30: 11 guides, recommended by the two weakest areas, with persisted checklist progress. */
  async playbooks(programmeId: string): Promise<Array<Playbook & { done: string[]; recommended: boolean }>> {
    const [maturity, progress] = await Promise.all([
      this.maturity(programmeId),
      this.db.selectFrom("discovery_playbook_progress").select(["playbook_id", "item_key"]).where("programme_id", "=", programmeId).execute(),
    ]);
    const scores: MaturityScores | null = maturity.scores;
    const weak = scores ? [...MATURITY_AREAS].sort((a, b) => scores[a] - scores[b]).slice(0, 2) : ["strategy", "adoption"];
    return PLAYBOOKS_CATALOGUE.map((p) => ({
      ...p,
      done: progress.filter((r) => r.playbook_id === p.id).map((r) => r.item_key).sort(),
      recommended: PLAYBOOK_AREAS[p.category].some((a) => (weak as string[]).includes(a)),
    }));
  }

  /** Idempotent: done inserts once (ON CONFLICT DO NOTHING); undone deletes. */
  async setProgress(programmeId: string, playbookId: string, itemKey: string, done: boolean): Promise<void> {
    const playbook = PLAYBOOKS_CATALOGUE.find((p) => p.id === playbookId);
    const [step, item] = itemKey.split(":").map(Number);
    if (!playbook || !playbook.steps[step!]?.checklist[item!]) throw new DiscoveryError("invalid_request");
    if (done) await this.db.insertInto("discovery_playbook_progress").values({ programme_id: programmeId, playbook_id: playbookId, item_key: itemKey, done_at: this.now() }).onConflict((oc) => oc.columns(["programme_id", "playbook_id", "item_key"]).doNothing()).execute();
    else await this.db.deleteFrom("discovery_playbook_progress").where("programme_id", "=", programmeId).where("playbook_id", "=", playbookId).where("item_key", "=", itemKey).execute();
  }
}
