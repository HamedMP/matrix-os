import { z } from "zod/v4";

/** Evidence kinds and points (spec "Skill levels"). No route accepts client-supplied points. */
export const RABBIT_EVIDENCE_POINTS = {
  pr_merged_clean: 3,
  review_accepted: 2,
  review_reverted: -2,
  tests_passed: 1,
  docs_pr_approved: 2,
  task_accepted: 1,
} as const;
export type RabbitEvidenceKind = keyof typeof RABBIT_EVIDENCE_POINTS | "eval_score";

/** eval_score earns ⌊score / 25⌋ (WS-4 race benchmark). */
export function evidencePoints(kind: RabbitEvidenceKind, score?: number): number {
  if (kind === "eval_score") return Math.floor(Math.max(0, Math.min(100, score ?? 0)) / 25);
  return RABBIT_EVIDENCE_POINTS[kind];
}

/** L1 at 0 … L10 at 500. */
export const RABBIT_LEVEL_THRESHOLDS = [0, 10, 25, 50, 90, 140, 200, 280, 380, 500] as const;

export function skillLevel(points: number): { level: number; progress: number } {
  const total = Math.max(0, points);
  let level = 1;
  for (let index = 0; index < RABBIT_LEVEL_THRESHOLDS.length; index += 1) if (total >= RABBIT_LEVEL_THRESHOLDS[index]!) level = index + 1;
  if (level === RABBIT_LEVEL_THRESHOLDS.length) return { level, progress: 1 };
  const floor = RABBIT_LEVEL_THRESHOLDS[level - 1]!;
  const next = RABBIT_LEVEL_THRESHOLDS[level]!;
  return { level, progress: (total - floor) / (next - floor) };
}

export const RabbitSkillSchema = z.object({
  area: z.string().min(1).max(40),
  level: z.number().int().min(1).max(10),
  /** 0–1 toward the next level; 0 with no evidence (never a fill over an empty set). */
  progress: z.number().min(0).max(1),
  points: z.number().int(),
  /** The most recent qualifying result, e.g. "+1 level: 12 PRs merged without fixes". */
  caption: z.string().max(160).nullable(),
}).strict();
export type RabbitSkill = z.infer<typeof RabbitSkillSchema>;
export const RabbitSkillsResponseSchema = z.object({ skills: z.array(RabbitSkillSchema).max(16) }).strict();
