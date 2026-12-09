import { z } from "zod/v4";

/** R31 maturity areas and their weights (ported from finna-discovery's assessment model). */
export const MATURITY_AREAS = ["strategy", "data", "technology", "people", "governance", "adoption"] as const;
export const MaturityAreaSchema = z.enum(MATURITY_AREAS);
export type MaturityArea = z.infer<typeof MaturityAreaSchema>;
export const MATURITY_AREA_LABELS: Record<MaturityArea, string> = { strategy: "Strategy", data: "Data", technology: "Technology", people: "People", governance: "Governance", adoption: "Adoption" };
export const MATURITY_WEIGHTS: Record<MaturityArea, number> = { strategy: 0.15, data: 0.2, technology: 0.15, people: 0.2, governance: 0.1, adoption: 0.2 };
export const MATURITY_LEVEL_LABELS = { 1: "Initial", 2: "Adopted", 3: "Defined", 4: "Managed", 5: "Optimized" } as const;

export const ReadinessQuestionSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9_]{1,40}$/),
  area: MaturityAreaSchema,
  question: z.string().max(300),
  type: z.enum(["single", "multiple"]),
  weight: z.number().positive().max(5),
  options: z.array(z.strictObject({ value: z.string().regex(/^[a-z0-9_]{1,40}$/), label: z.string().max(160), score: z.number().min(0).max(100) })).min(2).max(12),
  source: z.enum(["ported", "new"]),
});
export type ReadinessQuestion = z.infer<typeof ReadinessQuestionSchema>;

/** "Not sure · Tully will ask the team" (78.21) is its own answer. */
export const NOT_SURE = "not_sure";
export const ReadinessAnswerSchema = z.union([z.literal(NOT_SURE), z.array(z.string().regex(/^[a-z0-9_]{1,40}$/)).min(1).max(12)]);
export type ReadinessAnswer = z.infer<typeof ReadinessAnswerSchema>;

export const ReadinessSchema = z.strictObject({
  questions: z.array(ReadinessQuestionSchema).max(20),
  answers: z.record(z.string(), ReadinessAnswerSchema),
  revision: z.number().int().positive(),
  finishedAt: z.iso.datetime().nullable(),
});
export type Readiness = z.infer<typeof ReadinessSchema>;
export const SaveReadinessRequestSchema = z.strictObject({ baseRevision: z.number().int().positive(), answers: z.record(z.string(), ReadinessAnswerSchema), finish: z.boolean().default(false) });

export const MaturityScoresSchema = z.strictObject(Object.fromEntries(MATURITY_AREAS.map((a) => [a, z.number().min(0).max(5)])) as Record<MaturityArea, z.ZodNumber>);
export type MaturityScores = z.infer<typeof MaturityScoresSchema>;

export const MaturitySchema = z.strictObject({
  scores: MaturityScoresSchema.nullable(),
  overall: z.number().min(0).max(5).nullable(),
  level: z.number().int().min(1).max(5).nullable(),
  signals: z.array(z.strictObject({ area: MaturityAreaSchema, effect: z.string().max(120) })).max(6),
  history: z.array(z.strictObject({ at: z.iso.datetime(), overall: z.number(), level: z.number().int() })).max(50),
  nextActions: z.array(z.string().max(200)).max(5),
});
export type Maturity = z.infer<typeof MaturitySchema>;

/** Area scores on a 0–5 scale from the readiness answers (finna `calculateMaturityScores`, with multiples capped at 1.5× the best option). */
export function scoreReadiness(questions: readonly ReadinessQuestion[], answers: Readonly<Record<string, ReadinessAnswer>>): MaturityScores | null {
  const totals = Object.fromEntries(MATURITY_AREAS.map((a) => [a, { total: 0, max: 0 }])) as Record<MaturityArea, { total: number; max: number }>;
  let answered = 0;
  for (const q of questions) {
    const answer = answers[q.id];
    if (!answer || answer === NOT_SURE) continue;
    answered += 1;
    const best = Math.max(...q.options.map((o) => o.score));
    const max = q.type === "multiple" ? best * 1.5 : best;
    const picked = q.options.filter((o) => answer.includes(o.value)).map((o) => o.score);
    const score = q.type === "multiple" ? Math.min(picked.reduce((s, v) => s + v, 0), max) : picked[0] ?? 0;
    totals[q.area].total += score * q.weight;
    totals[q.area].max += max * q.weight;
  }
  if (answered === 0) return null;
  return Object.fromEntries(MATURITY_AREAS.map((a) => [a, totals[a].max === 0 ? 0 : Math.round((totals[a].total / totals[a].max) * 5 * 10) / 10])) as MaturityScores;
}

export interface DiscoverySignals {
  connectedLog: boolean;
  liveAutomations: number;
  hasAiPolicy: boolean;
}

/** R31 signals: a connected log raises Data by 0.2, live automations raise Adoption by 0.3, and no AI policy caps Governance at 2. */
export function applySignals(scores: MaturityScores, signals: DiscoverySignals): { scores: MaturityScores; applied: Array<{ area: MaturityArea; effect: string }> } {
  const next = { ...scores };
  const applied: Array<{ area: MaturityArea; effect: string }> = [];
  if (signals.connectedLog) { next.data = Math.min(5, Math.round((next.data + 0.2) * 10) / 10); applied.push({ area: "data", effect: "+0.2 · an event log is connected" }); }
  if (signals.liveAutomations > 0) { next.adoption = Math.min(5, Math.round((next.adoption + 0.3) * 10) / 10); applied.push({ area: "adoption", effect: "+0.3 · automations are live" }); }
  if (!signals.hasAiPolicy && next.governance > 2) { next.governance = 2; applied.push({ area: "governance", effect: "capped at 2 · no AI use policy yet" }); }
  return { scores: next, applied };
}

export function overallMaturity(scores: MaturityScores): { overall: number; level: number } {
  const overall = Math.round(MATURITY_AREAS.reduce((s, a) => s + scores[a] * MATURITY_WEIGHTS[a], 0) * 10) / 10;
  const level = overall >= 4 ? 5 : overall >= 3 ? 4 : overall >= 2 ? 3 : overall >= 1 ? 2 : 1;
  return { overall, level };
}

export const PLAYBOOK_CATEGORIES = ["getting_started", "change_management", "evaluation", "scaling", "governance"] as const;
export const PLAYBOOK_CATEGORY_LABELS: Record<(typeof PLAYBOOK_CATEGORIES)[number], string> = {
  getting_started: "Getting started", change_management: "Change management", evaluation: "Evaluation", scaling: "Scaling", governance: "Governance",
};
export const PlaybookSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,60}$/),
  title: z.string().max(160),
  description: z.string().max(600),
  category: z.enum(PLAYBOOK_CATEGORIES),
  source: z.enum(["ported", "new"]),
  steps: z.array(z.strictObject({ title: z.string().max(160), description: z.string().max(600), checklist: z.array(z.string().max(200)).max(12) })).min(1).max(10),
});
export type Playbook = z.infer<typeof PlaybookSchema>;

/** Playbook ids that address an area, used to recommend by the weakest area. */
export const PLAYBOOK_AREAS: Record<(typeof PLAYBOOK_CATEGORIES)[number], MaturityArea[]> = {
  getting_started: ["strategy", "adoption"], change_management: ["people"], evaluation: ["technology", "data"], scaling: ["adoption"], governance: ["governance"],
};

export const PlaybookListSchema = z.strictObject({
  items: z.array(PlaybookSchema.extend({ done: z.array(z.string().max(80)).max(200), recommended: z.boolean() })).max(30),
});
export const PlaybookProgressRequestSchema = z.strictObject({ itemKey: z.string().regex(/^\d{1,2}:\d{1,2}$/), done: z.boolean() });
