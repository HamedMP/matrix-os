import { z } from "zod/v4";
import { FindingIdSchema, IdeaIdSchema, ProgrammeIdSchema } from "./ids.js";

export const IDEA_LIMITS = { titleMax: 160, problemMax: 2_000, risksMax: 10, evidenceMax: 50, reasonMax: 300 } as const;

export const IdeaStatusSchema = z.enum(["open", "in_review", "project", "declined"]);
export type IdeaStatus = z.infer<typeof IdeaStatusSchema>;

export const IdeaSourcesSchema = z.strictObject({
  interviews: z.number().int().nonnegative(),
  captures: z.number().int().nonnegative(),
  logs: z.number().int().nonnegative(),
  sops: z.number().int().nonnegative(),
  responses: z.number().int().nonnegative(),
});
export type IdeaSources = z.infer<typeof IdeaSourcesSchema>;

const Level = z.number().int().min(1).max(3);
const Money = z.number().nonnegative().max(1e9).nullable();

export const IdeaInputSchema = z.strictObject({
  title: z.string().trim().min(1).max(IDEA_LIMITS.titleMax),
  problem: z.string().trim().max(IDEA_LIMITS.problemMax),
  teams: z.array(z.string().trim().min(1).max(60)).max(20),
  impact: Level,
  effort: Level,
  hoursPerWeek: z.number().nonnegative().max(10_000).nullable(),
  valuePerYear: Money,
  setupCost: Money,
  risks: z.array(z.strictObject({ risk: z.string().trim().min(1).max(300), mitigation: z.string().trim().max(300) })).max(IDEA_LIMITS.risksMax),
  assumption: z.string().trim().max(300),
  findingIds: z.array(FindingIdSchema).max(IDEA_LIMITS.evidenceMax),
});
export type IdeaInput = z.infer<typeof IdeaInputSchema>;

export const IdeaSchema = z.strictObject({
  id: IdeaIdSchema,
  programmeId: ProgrammeIdSchema,
  status: IdeaStatusSchema,
  declineReason: z.string().max(IDEA_LIMITS.reasonMax).nullable(),
  foundBy: z.strictObject({ kind: z.enum(["rabbit", "person"]), name: z.string().max(60) }),
  revision: z.number().int().positive(),
  sources: IdeaSourcesSchema,
  createdAt: z.iso.datetime(),
  input: IdeaInputSchema,
});
export type Idea = z.infer<typeof IdeaSchema>;
export const IdeaListSchema = z.strictObject({ items: z.array(IdeaSchema).max(500) });

export const UpdateIdeaRequestSchema = z.strictObject({ baseRevision: z.number().int().positive(), input: IdeaInputSchema });
export const IdeaStatusRequestSchema = z.discriminatedUnion("status", [
  z.strictObject({ baseRevision: z.number().int().positive(), status: z.literal("open") }),
  z.strictObject({ baseRevision: z.number().int().positive(), status: z.literal("in_review") }),
  z.strictObject({ baseRevision: z.number().int().positive(), status: z.literal("project") }),
  z.strictObject({ baseRevision: z.number().int().positive(), status: z.literal("declined"), reason: z.string().trim().min(1).max(IDEA_LIMITS.reasonMax) }),
]);

export function sourceCount(sources: IdeaSources): number {
  return sources.interviews + sources.captures + sources.logs + sources.sops + sources.responses;
}

/** R25: `impact(1–3) × 2 − effort(1–3) + min(sources, 12) / 4`. */
export function ideaScore(input: Pick<IdeaInput, "impact" | "effort">, sources: IdeaSources): number {
  return input.impact * 2 - input.effort + Math.min(sourceCount(sources), 12) / 4;
}

/** Ranked list order: score, then hours/week (unknown last), then title for a stable order. */
export function rankIdeas<T extends { input: IdeaInput; sources: IdeaSources }>(ideas: readonly T[]): T[] {
  return [...ideas].sort((a, b) =>
    ideaScore(b.input, b.sources) - ideaScore(a.input, a.sources)
    || (b.input.hoursPerWeek ?? -1) - (a.input.hoursPerWeek ?? -1)
    || a.input.title.localeCompare(b.input.title));
}

/** Quick wins sit top-left: high impact, low effort. */
export function isQuickWin(input: Pick<IdeaInput, "impact" | "effort">): boolean {
  return input.impact >= 2 && input.effort === 1;
}

/** R26: High with ≥2 measured sources (capture or log), Medium with 1, Low when interview-only (or no evidence). */
export function ideaConfidence(sources: IdeaSources): "high" | "medium" | "low" {
  const measured = sources.captures + sources.logs;
  if (measured >= 2) return "high";
  if (measured === 1) return "medium";
  return "low";
}

/** Payback in months from setup cost and yearly value; null when either is unknown or there is no value. */
export function paybackMonths(input: Pick<IdeaInput, "setupCost" | "valuePerYear">): number | null {
  if (input.setupCost === null || input.valuePerYear === null || input.valuePerYear <= 0) return null;
  return Math.round((input.setupCost / (input.valuePerYear / 12)) * 10) / 10;
}

export const LEVEL_LABELS = { 1: "Low", 2: "Medium", 3: "High" } as const;

/** R27 adoption stages, in order. */
export const PROJECT_STAGES = ["discovery", "evaluation", "pilot", "deployment", "monitoring"] as const;
export const ProjectStageSchema = z.enum(PROJECT_STAGES);
export type ProjectStage = z.infer<typeof ProjectStageSchema>;
export const PROJECT_STAGE_LABELS: Record<ProjectStage, string> = { discovery: "Discovery", evaluation: "Evaluation", pilot: "Pilot", deployment: "Deployment", monitoring: "Monitoring" };

export const ProjectSchema = z.strictObject({
  ideaId: IdeaIdSchema,
  title: z.string().max(IDEA_LIMITS.titleMax),
  teams: z.array(z.string().max(60)).max(20),
  stage: ProjectStageSchema,
  revision: z.number().int().positive(),
  evidence: z.number().int().nonnegative(),
  worker: z.string().max(80).nullable(),
});
export type Project = z.infer<typeof ProjectSchema>;
export const ProjectListSchema = z.strictObject({ items: z.array(ProjectSchema).max(500) });
export const MoveProjectRequestSchema = z.strictObject({ baseRevision: z.number().int().positive(), stage: ProjectStageSchema });

/** R28 automation pattern (catalogue). Benefit and effort are qualitative: nothing here is measured for the customer. */
export const AutomationPatternSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,60}$/),
  title: z.string().max(160),
  description: z.string().max(600),
  category: z.string().max(40),
  difficulty: z.enum(["easy", "medium", "hard"]),
  benefit: z.enum(["low", "medium", "high"]),
  overview: z.string().max(1_000),
  sequence: z.array(z.string().max(300)).max(20),
  pilotChecks: z.array(z.string().max(300)).max(20),
  tools: z.array(z.string().max(60)).max(20),
  matchTerms: z.array(z.string().max(60)).max(30),
  source: z.enum(["ported", "new"]),
});
export type AutomationPattern = z.infer<typeof AutomationPatternSchema>;
export const PatternWithMatchesSchema = AutomationPatternSchema.extend({ seenInDiscovery: z.number().int().nonnegative() });
export const PatternListSchema = z.strictObject({ total: z.number().int().nonnegative(), items: z.array(PatternWithMatchesSchema).max(200) });

/** "Seen in your discovery": how many shared findings mention any of the pattern's terms (whole-word, case-insensitive). */
export function countPatternMatches(pattern: Pick<AutomationPattern, "matchTerms">, statements: readonly string[]): number {
  const terms = pattern.matchTerms.map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (!terms.length) return 0;
  const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\b(${terms.map(escape).join("|")})\\b`, "i");
  return statements.filter((s) => re.test(s)).length;
}
