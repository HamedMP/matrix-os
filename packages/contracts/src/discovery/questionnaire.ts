import { z } from "zod/v4";
import { ProgrammeIdSchema } from "./ids.js";

export const QUESTIONNAIRE_LIMITS = {
  titleMax: 120,
  introMax: 1_000,
  questionsMax: 50,
  optionsMax: 20,
  optionMax: 120,
  promptMax: 300,
  answerTextMax: 8 * 1024,
  breakdownMin: 3,
} as const;

export const QuestionnaireIdSchema = z.string().regex(/^dqn_[a-z2-7]{26}$/);
export const QuestionnaireResponseIdSchema = z.string().regex(/^dqr_[a-z2-7]{26}$/);

/** Types answerable everywhere, plus desktop-only types that fall back to a long-text answer on web and phones (R14, R15). */
export const WEB_QUESTION_TYPES = ["short", "long", "single", "multi", "scale", "number"] as const;
export const DESKTOP_ONLY_QUESTION_TYPES = ["voice", "screen_recording", "process_entry", "tool_usage"] as const;
export const QUESTION_TYPE_LABELS: Record<(typeof WEB_QUESTION_TYPES)[number] | (typeof DESKTOP_ONLY_QUESTION_TYPES)[number], string> = {
  short: "Short answer", long: "Long answer", single: "One choice", multi: "Several choices", scale: "Scale 1–5", number: "Number",
  voice: "Voice answer (desktop)", screen_recording: "Screen recording (desktop)", process_entry: "Process steps (desktop)", tool_usage: "Tool usage (desktop)",
};

const Base = {
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
  prompt: z.string().trim().min(1).max(QUESTIONNAIRE_LIMITS.promptMax),
  help: z.string().trim().max(300).optional(),
  section: z.string().trim().max(60).optional(),
  required: z.boolean(),
};
const Options = z.array(z.string().trim().min(1).max(QUESTIONNAIRE_LIMITS.optionMax)).min(1).max(QUESTIONNAIRE_LIMITS.optionsMax)
  .refine((options) => new Set(options).size === options.length, "options must be unique");

export const QuestionSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...Base, type: z.literal("short"), placeholder: z.string().max(120).optional() }),
  z.strictObject({ ...Base, type: z.literal("long"), placeholder: z.string().max(200).optional() }),
  z.strictObject({ ...Base, type: z.literal("single"), options: Options, allowOther: z.boolean() }),
  z.strictObject({ ...Base, type: z.literal("multi"), options: Options, allowOther: z.boolean() }),
  z.strictObject({ ...Base, type: z.literal("scale"), minLabel: z.string().max(40).optional(), maxLabel: z.string().max(40).optional() }),
  z.strictObject({ ...Base, type: z.literal("number"), unit: z.string().max(20).optional() }),
  z.strictObject({ ...Base, type: z.literal("voice") }),
  z.strictObject({ ...Base, type: z.literal("screen_recording") }),
  z.strictObject({ ...Base, type: z.literal("process_entry") }),
  z.strictObject({ ...Base, type: z.literal("tool_usage") }),
]);
export type Question = z.infer<typeof QuestionSchema>;
export type QuestionType = Question["type"];

export function isDesktopOnly(type: QuestionType): boolean {
  return (DESKTOP_ONLY_QUESTION_TYPES as readonly string[]).includes(type);
}

export const QuestionnaireDraftSchema = z.strictObject({
  title: z.string().trim().max(QUESTIONNAIRE_LIMITS.titleMax),
  intro: z.string().trim().max(QUESTIONNAIRE_LIMITS.introMax),
  team: z.string().trim().max(60),
  questions: z.array(QuestionSchema).max(QUESTIONNAIRE_LIMITS.questionsMax).refine((qs) => new Set(qs.map((q) => q.id)).size === qs.length, "question ids must be unique"),
});
export type QuestionnaireDraft = z.infer<typeof QuestionnaireDraftSchema>;

export const PublishableQuestionnaireSchema = QuestionnaireDraftSchema.extend({
  title: z.string().trim().min(1).max(QUESTIONNAIRE_LIMITS.titleMax),
  questions: z.array(QuestionSchema).min(1).max(QUESTIONNAIRE_LIMITS.questionsMax),
});

export const QuestionnaireSchema = z.strictObject({
  id: QuestionnaireIdSchema,
  programmeId: ProgrammeIdSchema,
  status: z.enum(["draft", "published", "closed"]),
  revision: z.number().int().positive(),
  draft: QuestionnaireDraftSchema,
  counts: z.strictObject({ done: z.number().int().nonnegative(), open: z.number().int().nonnegative() }),
  createdAt: z.iso.datetime(),
  publishedAt: z.iso.datetime().nullable(),
});
export type Questionnaire = z.infer<typeof QuestionnaireSchema>;
export const QuestionnaireListSchema = z.strictObject({ items: z.array(QuestionnaireSchema).max(100), nextCursor: z.string().nullable() });

export const QuestionnaireTemplateSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  team: z.enum(["Operations", "Finance", "General", "Sales", "IT", "HR"]),
  title: z.string().max(QUESTIONNAIRE_LIMITS.titleMax),
  intro: z.string().max(QUESTIONNAIRE_LIMITS.introMax),
  source: z.enum(["ported", "new"]),
  questions: z.array(QuestionSchema).min(1).max(QUESTIONNAIRE_LIMITS.questionsMax),
});
export type QuestionnaireTemplate = z.infer<typeof QuestionnaireTemplateSchema>;

/** One answer, by question type. Desktop-only types are answered as text on web. */
export const AnswerValueSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("text"), text: z.string().max(QUESTIONNAIRE_LIMITS.answerTextMax) }),
  z.strictObject({ kind: z.literal("choice"), selected: z.array(z.string().max(QUESTIONNAIRE_LIMITS.optionMax)).max(QUESTIONNAIRE_LIMITS.optionsMax), other: z.string().max(200).optional() }),
  z.strictObject({ kind: z.literal("scale"), value: z.number().int().min(1).max(5) }),
  z.strictObject({ kind: z.literal("number"), value: z.number().finite().min(-1e12).max(1e12) }),
]);
export type AnswerValue = z.infer<typeof AnswerValueSchema>;

/** Whether an answer fits its question (option membership, single vs multi, text for desktop-only types). */
export function answerFits(question: Question, answer: AnswerValue): boolean {
  switch (question.type) {
    case "short":
    case "long":
    case "voice":
    case "screen_recording":
    case "process_entry":
    case "tool_usage":
      return answer.kind === "text";
    case "single":
    case "multi": {
      if (answer.kind !== "choice") return false;
      if (question.type === "single" && answer.selected.length + (answer.other ? 1 : 0) > 1) return false;
      if (answer.other && !question.allowOther) return false;
      return answer.selected.every((s) => question.options.includes(s));
    }
    case "scale":
      return answer.kind === "scale";
    case "number":
      return answer.kind === "number";
    default: {
      const exhaustive: never = question;
      return exhaustive;
    }
  }
}

export const SaveAnswerRequestSchema = z.strictObject({ questionId: Base.id, answer: AnswerValueSchema.nullable() });

/** The respondent's own form (R15): their answers only. */
export const MyQuestionnaireSchema = z.strictObject({
  questionnaire: z.strictObject({ id: QuestionnaireIdSchema, title: z.string(), intro: z.string(), questions: z.array(QuestionSchema).max(QUESTIONNAIRE_LIMITS.questionsMax) }),
  responseId: QuestionnaireResponseIdSchema.nullable(),
  submitted: z.boolean(),
  answers: z.record(z.string(), AnswerValueSchema),
});
export type MyQuestionnaire = z.infer<typeof MyQuestionnaireSchema>;

/** R16 summaries: aggregate only, never one person's answer. */
export const QuestionSummarySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("choice"), questionId: z.string(), answered: z.number().int().nonnegative(), counts: z.record(z.string(), z.number().int().nonnegative()), other: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal("scale"), questionId: z.string(), answered: z.number().int().nonnegative(), histogram: z.array(z.number().int().nonnegative()).length(5), mean: z.number().nullable() }),
  z.strictObject({ kind: z.literal("number"), questionId: z.string(), answered: z.number().int().nonnegative(), mean: z.number().nullable(), total: z.number().nullable() }),
  z.strictObject({ kind: z.literal("text"), questionId: z.string(), answered: z.number().int().nonnegative() }),
]);
export type QuestionSummary = z.infer<typeof QuestionSummarySchema>;

export const QuestionnaireResponsesSchema = z.strictObject({
  people: z.array(z.strictObject({ label: z.string().max(160), status: z.enum(["done", "open"]), answered: z.number().int().nonnegative(), total: z.number().int().nonnegative() })).max(5_000),
  summaries: z.array(QuestionSummarySchema).max(QUESTIONNAIRE_LIMITS.questionsMax),
  done: z.number().int().nonnegative(),
});
export type QuestionnaireResponses = z.infer<typeof QuestionnaireResponsesSchema>;

/** Spreadsheet formula injection guard for every CSV export (R13, R16, R19, R39). */
export function csvCell(value: string | number | null): string {
  if (value === null) return "";
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
