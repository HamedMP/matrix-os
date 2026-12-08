import type { Selectable } from "kysely";
import {
  AnswerValueSchema,
  PublishableQuestionnaireSchema,
  QuestionnaireDraftSchema,
  answerFits,
  attributionFor,
  csvCell,
  type AnswerValue,
  type MyQuestionnaire,
  type Question,
  type Questionnaire,
  type QuestionnaireDraft,
  type QuestionnaireResponses,
  type QuestionSummary,
} from "@matrix-os/contracts/discovery";
import { QUESTIONNAIRE_TEMPLATES } from "./catalog/questionnaire-templates.js";
import type { DiscoveryDb, DiscoveryQuestionnairesTable, DiscoveryTrx } from "./database.js";
import { DiscoveryError } from "./errors.js";
import { appendDiscoveryEvent } from "./events.js";
import { newDiscoveryId } from "./ids.js";

type Row = Selectable<DiscoveryQuestionnairesTable>;
const iso = (value: Date | string) => new Date(value).toISOString();
const PARTICIPANT_PREFIX = "participant:";

function draftOf(row: Row): QuestionnaireDraft {
  return QuestionnaireDraftSchema.parse(typeof row.draft === "string" ? JSON.parse(row.draft) : row.draft);
}

function parseAnswer(value: unknown): AnswerValue {
  return AnswerValueSchema.parse(typeof value === "string" ? JSON.parse(value) : value);
}

/** R14–R16. Submitting is sharing: summaries and CSV read submitted responses only. */
export class QuestionnaireService {
  private readonly now: () => Date;
  constructor(private readonly db: DiscoveryDb, now?: () => Date) {
    this.now = now ?? (() => new Date());
  }

  templates() {
    return QUESTIONNAIRE_TEMPLATES;
  }

  private async counts(ids: string[]): Promise<Map<string, { done: number; open: number }>> {
    const out = new Map<string, { done: number; open: number }>();
    if (!ids.length) return out;
    const rows = await this.db.selectFrom("discovery_questionnaire_responses")
      .select(["questionnaire_id", (eb) => eb.fn.count<string>("submitted_at").as("done"), (eb) => eb.fn.countAll<string>().as("all")])
      .where("questionnaire_id", "in", ids).groupBy("questionnaire_id").execute();
    for (const r of rows) out.set(r.questionnaire_id, { done: Number(r.done), open: Number(r.all) - Number(r.done) });
    return out;
  }

  private view(row: Row, counts?: { done: number; open: number }): Questionnaire {
    return {
      id: row.id, programmeId: row.programme_id, status: row.status, revision: Number(row.revision), draft: draftOf(row),
      counts: counts ?? { done: 0, open: 0 }, createdAt: iso(row.created_at), publishedAt: row.published_at ? iso(row.published_at) : null,
    };
  }

  private async row(programmeId: string, id: string): Promise<Row> {
    const row = await this.db.selectFrom("discovery_questionnaires").selectAll().where("id", "=", id).where("programme_id", "=", programmeId).executeTakeFirst();
    if (!row) throw new DiscoveryError("not_found");
    return row;
  }

  async list(programmeId: string): Promise<Questionnaire[]> {
    const rows = await this.db.selectFrom("discovery_questionnaires").selectAll().where("programme_id", "=", programmeId).orderBy("created_at", "desc").limit(100).execute();
    const counts = await this.counts(rows.map((r) => r.id));
    return rows.map((r) => this.view(r, counts.get(r.id)));
  }

  async get(programmeId: string, id: string): Promise<Questionnaire> {
    const row = await this.row(programmeId, id);
    return this.view(row, (await this.counts([id])).get(id));
  }

  async create(programmeId: string, actorId: string, input: { templateId?: string; draft?: QuestionnaireDraft }): Promise<Questionnaire> {
    let draft: QuestionnaireDraft;
    if (input.templateId) {
      const template = QUESTIONNAIRE_TEMPLATES.find((t) => t.id === input.templateId);
      if (!template) throw new DiscoveryError("invalid_request");
      draft = { title: template.title, intro: template.intro, team: template.team, questions: template.questions };
    } else {
      draft = QuestionnaireDraftSchema.parse(input.draft ?? { title: "", intro: "", team: "", questions: [] });
    }
    const id = newDiscoveryId("questionnaire");
    const at = this.now();
    await this.db.transaction().execute(async (trx) => {
      await trx.insertInto("discovery_questionnaires").values({ id, programme_id: programmeId, status: "draft", revision: 1, draft: JSON.stringify(draft), created_by: actorId, created_at: at, updated_at: at, published_at: null }).execute();
      await appendDiscoveryEvent(trx, programmeId, "programme.updated", { questionnaireId: id, revision: 1, status: "draft" }, at);
    });
    return this.get(programmeId, id);
  }

  /** Revision-checked; a published questionnaire stays publishable and keeps its question ids (answers reference them). */
  async update(programmeId: string, id: string, baseRevision: number, draft: QuestionnaireDraft, status?: "published" | "closed"): Promise<Questionnaire> {
    const parsed = QuestionnaireDraftSchema.parse(draft);
    const current = await this.row(programmeId, id);
    if (status === "published" || current.status === "published") {
      if (!PublishableQuestionnaireSchema.safeParse(parsed).success) throw new DiscoveryError("invalid_request");
      if (current.status === "published") {
        const before = new Set(draftOf(current).questions.map((q) => q.id));
        if ([...before].some((qid) => !parsed.questions.some((q) => q.id === qid))) throw new DiscoveryError("invalid_request");
      }
    }
    const at = this.now();
    const ok = await this.db.transaction().execute(async (trx) => {
      const row = await trx.updateTable("discovery_questionnaires")
        .set((eb) => ({ draft: JSON.stringify(parsed), revision: eb("revision", "+", 1) as never, updated_at: at, ...(status ? { status } : {}), ...(status === "published" && !current.published_at ? { published_at: at } : {}) }))
        .where("id", "=", id).where("programme_id", "=", programmeId).where("revision", "=", String(baseRevision))
        .returning(["revision", "status"]).executeTakeFirst();
      if (!row) return false;
      await appendDiscoveryEvent(trx, programmeId, "programme.updated", { questionnaireId: id, revision: Number(row.revision), status: row.status }, at);
      return true;
    });
    if (!ok) throw new DiscoveryError("revision_conflict", { current: await this.get(programmeId, id) });
    return this.get(programmeId, id);
  }

  private async participantFor(trx: DiscoveryTrx | DiscoveryDb, programmeId: string, key: string, create: { displayName: string } | null): Promise<string | null> {
    if (key.startsWith(PARTICIPANT_PREFIX)) {
      const row = await trx.selectFrom("discovery_participants").select("id").where("id", "=", key.slice(PARTICIPANT_PREFIX.length)).where("programme_id", "=", programmeId).executeTakeFirst();
      return row?.id ?? null;
    }
    if (create) {
      await trx.insertInto("discovery_participants").values({
        id: newDiscoveryId("participant"), programme_id: programmeId, kind: "member", actor_id: key, email_hmac: null, email_enc: null,
        display_name: create.displayName.slice(0, 120) || "Member", role_label: "", team_label: "", labels_revision: 1, created_at: this.now(),
      }).onConflict((oc) => oc.columns(["programme_id", "actor_id"]).where("actor_id", "is not", null).doNothing()).execute();
    }
    const row = await trx.selectFrom("discovery_participants").select("id").where("programme_id", "=", programmeId).where("actor_id", "=", key).executeTakeFirst();
    return row?.id ?? null;
  }

  async mine(programmeId: string, id: string, key: string): Promise<MyQuestionnaire> {
    const row = await this.row(programmeId, id);
    if (row.status === "draft") throw new DiscoveryError("not_found");
    const draft = draftOf(row);
    const participantId = await this.participantFor(this.db, programmeId, key, null);
    const response = participantId
      ? await this.db.selectFrom("discovery_questionnaire_responses").select(["id", "submitted_at"]).where("questionnaire_id", "=", id).where("participant_id", "=", participantId).executeTakeFirst()
      : undefined;
    const answers = response ? await this.db.selectFrom("discovery_questionnaire_answers").select(["question_id", "answer"]).where("response_id", "=", response.id).execute() : [];
    return {
      questionnaire: { id, title: draft.title, intro: draft.intro, questions: draft.questions },
      responseId: response?.id ?? null,
      submitted: Boolean(response?.submitted_at),
      answers: Object.fromEntries(answers.map((a) => [a.question_id, parseAnswer(a.answer)])),
    };
  }

  /** R15 autosave: one upsert per question, idempotent; nothing changes after submit; validated against the question. */
  async saveAnswer(programmeId: string, id: string, key: string, displayName: string, questionId: string, answer: AnswerValue | null): Promise<void> {
    const row = await this.row(programmeId, id);
    if (row.status !== "published") throw new DiscoveryError("invalid_request");
    const question = draftOf(row).questions.find((q) => q.id === questionId);
    if (!question || (answer && !answerFits(question, answer))) throw new DiscoveryError("invalid_request");
    const at = this.now();
    await this.db.transaction().execute(async (trx) => {
      const participantId = await this.participantFor(trx, programmeId, key, { displayName });
      if (!participantId) throw new DiscoveryError("not_found");
      await trx.insertInto("discovery_questionnaire_responses").values({ id: newDiscoveryId("questionnaireResponse"), questionnaire_id: id, programme_id: programmeId, participant_id: participantId, submitted_at: null, created_at: at, updated_at: at })
        .onConflict((oc) => oc.columns(["questionnaire_id", "participant_id"]).doNothing()).execute();
      const response = await trx.selectFrom("discovery_questionnaire_responses").select(["id", "submitted_at"]).where("questionnaire_id", "=", id).where("participant_id", "=", participantId).forUpdate().executeTakeFirstOrThrow();
      if (response.submitted_at) throw new DiscoveryError("invalid_request");
      if (answer === null) await trx.deleteFrom("discovery_questionnaire_answers").where("response_id", "=", response.id).where("question_id", "=", questionId).execute();
      else await trx.insertInto("discovery_questionnaire_answers").values({ response_id: response.id, question_id: questionId, answer: JSON.stringify(answer), updated_at: at })
        .onConflict((oc) => oc.columns(["response_id", "question_id"]).doUpdateSet({ answer: JSON.stringify(answer), updated_at: at })).execute();
      await trx.updateTable("discovery_questionnaire_responses").set({ updated_at: at }).where("id", "=", response.id).execute();
    });
  }

  /** Submitting is sharing (R16). Every required question must have an answer. */
  async submit(programmeId: string, id: string, key: string, showName = false): Promise<void> {
    const row = await this.row(programmeId, id);
    if (row.status !== "published") throw new DiscoveryError("invalid_request");
    const participantId = await this.participantFor(this.db, programmeId, key, null);
    if (!participantId) throw new DiscoveryError("invalid_request");
    const at = this.now();
    await this.db.transaction().execute(async (trx) => {
      const response = await trx.selectFrom("discovery_questionnaire_responses").select(["id", "submitted_at"]).where("questionnaire_id", "=", id).where("participant_id", "=", participantId).forUpdate().executeTakeFirst();
      if (!response) throw new DiscoveryError("invalid_request");
      if (response.submitted_at) return;
      const answered = new Set((await trx.selectFrom("discovery_questionnaire_answers").select("question_id").where("response_id", "=", response.id).execute()).map((a) => a.question_id));
      if (draftOf(row).questions.some((q) => q.required && !answered.has(q.id))) throw new DiscoveryError("invalid_request");
      await trx.updateTable("discovery_questionnaire_responses").set({ submitted_at: at, show_name: showName, updated_at: at }).where("id", "=", response.id).where("submitted_at", "is", null).execute();
      await appendDiscoveryEvent(trx, programmeId, "programme.updated", { questionnaireId: id, submitted: 1 }, at);
    });
  }

  private async labelled(programmeId: string, id: string) {
    const people = await this.db.selectFrom("discovery_questionnaire_responses as r")
      .innerJoin("discovery_participants as p", "p.id", "r.participant_id")
      .select(["r.id", "r.submitted_at", "r.show_name", "p.role_label", "p.team_label", "p.display_name"])
      .where("r.questionnaire_id", "=", id).where("r.programme_id", "=", programmeId).limit(5_000).execute();
    const submitted = people.filter((p) => p.submitted_at);
    return people.map((p) => ({
      ...p,
      label: attributionFor({ roleLabel: p.role_label, teamLabel: p.team_label, displayName: p.display_name, showName: Boolean(p.submitted_at) && p.show_name }, {
        sameRoleInTeam: submitted.filter((o) => o.role_label === p.role_label && o.team_label === p.team_label).length,
        inTeam: submitted.filter((o) => o.team_label === p.team_label).length,
      }).label,
    }));
  }

  /** R16: who answered (labelled, with progress), and aggregates over submitted answers only. */
  async responses(programmeId: string, id: string): Promise<QuestionnaireResponses> {
    const row = await this.row(programmeId, id);
    const questions = draftOf(row).questions;
    const people = await this.labelled(programmeId, id);
    const answers = people.length ? await this.db.selectFrom("discovery_questionnaire_answers").select(["response_id", "question_id", "answer"]).where("response_id", "in", people.map((p) => p.id)).execute() : [];
    const answeredBy = new Map<string, number>();
    for (const a of answers) answeredBy.set(a.response_id, (answeredBy.get(a.response_id) ?? 0) + 1);
    const submittedIds = new Set(people.filter((p) => p.submitted_at).map((p) => p.id));
    const shared = answers.filter((a) => submittedIds.has(a.response_id));
    return {
      people: people.map((p) => ({ label: p.label, status: p.submitted_at ? "done" : "open", answered: answeredBy.get(p.id) ?? 0, total: questions.length })),
      summaries: questions.map((q) => summarise(q, shared.filter((a) => a.question_id === q.id).map((a) => parseAnswer(a.answer)))),
      done: submittedIds.size,
    };
  }

  /** CSV of submitted responses: attribution labels, never names or emails; every cell formula-escaped. */
  async csv(programmeId: string, id: string): Promise<string> {
    const row = await this.row(programmeId, id);
    const questions = draftOf(row).questions;
    const people = (await this.labelled(programmeId, id)).filter((p) => p.submitted_at);
    const answers = people.length ? await this.db.selectFrom("discovery_questionnaire_answers").select(["response_id", "question_id", "answer"]).where("response_id", "in", people.map((p) => p.id)).execute() : [];
    const lines = [["respondent", ...questions.map((q) => q.prompt)].map(csvCell).join(",")];
    for (const person of people) {
      const mine = new Map(answers.filter((a) => a.response_id === person.id).map((a) => [a.question_id, parseAnswer(a.answer)]));
      lines.push([person.label, ...questions.map((q) => answerText(mine.get(q.id)))].map(csvCell).join(","));
    }
    return `${lines.join("\n")}\n`;
  }

  async countAll(programmeIds: string[]): Promise<number> {
    if (!programmeIds.length) return 0;
    const row = await this.db.selectFrom("discovery_questionnaires").select((eb) => eb.fn.countAll<string>().as("n")).where("programme_id", "in", programmeIds).where("status", "!=", "closed").executeTakeFirstOrThrow();
    return Number(row.n);
  }

  /** Overview source: submitted responses and how many are still open. */
  async responseCounts(programmeId: string): Promise<{ total: number; open: number }> {
    const rows = await this.db.selectFrom("discovery_questionnaire_responses").select([(eb) => eb.fn.count<string>("submitted_at").as("done"), (eb) => eb.fn.countAll<string>().as("all")]).where("programme_id", "=", programmeId).executeTakeFirstOrThrow();
    return { total: Number(rows.done), open: Number(rows.all) - Number(rows.done) };
  }
}

function answerText(answer: AnswerValue | undefined): string | null {
  if (!answer) return null;
  switch (answer.kind) {
    case "text": return answer.text;
    case "choice": return [...answer.selected, ...(answer.other ? [`Other: ${answer.other}`] : [])].join("; ");
    case "scale":
    case "number": return String(answer.value);
    default: {
      const exhaustive: never = answer;
      return exhaustive;
    }
  }
}

/** Aggregates only. An empty set gives null means, never a fake 0 average. */
export function summarise(question: Question, answers: AnswerValue[]): QuestionSummary {
  switch (question.type) {
    case "single":
    case "multi": {
      const counts: Record<string, number> = Object.fromEntries(question.options.map((o) => [o, 0]));
      let other = 0;
      for (const a of answers) if (a.kind === "choice") { for (const s of a.selected) if (s in counts) counts[s] = counts[s]! + 1; if (a.other) other += 1; }
      return { kind: "choice", questionId: question.id, answered: answers.length, counts, other };
    }
    case "scale": {
      const values = answers.flatMap((a) => (a.kind === "scale" ? [a.value] : []));
      const histogram = [0, 0, 0, 0, 0];
      for (const v of values) histogram[v - 1] = histogram[v - 1]! + 1;
      return { kind: "scale", questionId: question.id, answered: values.length, histogram, mean: values.length ? Math.round((values.reduce((s, v) => s + v, 0) / values.length) * 100) / 100 : null };
    }
    case "number": {
      const values = answers.flatMap((a) => (a.kind === "number" ? [a.value] : []));
      const total = values.reduce((s, v) => s + v, 0);
      return { kind: "number", questionId: question.id, answered: values.length, mean: values.length ? Math.round((total / values.length) * 100) / 100 : null, total: values.length ? total : null };
    }
    default:
      return { kind: "text", questionId: question.id, answered: answers.length };
  }
}

