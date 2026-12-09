import { z } from "zod/v4";
import { InsightPickSchema, SkillRowSchema, UsageSummarySchema } from "@matrix-os/contracts/academy";

/**
 * The AI Insights snapshot the owner's computer stores for Academy (spec 2796 §6): counts, skill rows and
 * picks only, never transcripts, prompts or paths. A snapshot that fails this schema is ignored.
 */
export const InsightsSnapshotSchema = z.object({
  sessionCount: z.number().int().nonnegative(),
  windowDays: z.number().int().positive().max(365),
  persona: z.string().max(60).nullable(),
  skills: z.array(SkillRowSchema).max(32),
  sources: z.array(z.object({ source: z.string().max(40), sessions: z.number().int().nonnegative(), uploaded: z.boolean() })).max(16),
  usage: UsageSummarySchema.nullable(),
  style: z.array(z.string().max(30)).max(4),
  picks: z.array(InsightPickSchema).max(20),
  findings: z.object({ fixed: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
  hoursBackPerWeek: z.number().nonnegative().nullable(),
  tutorTip: z.string().max(120).nullable(),
});
export type InsightsSnapshot = z.infer<typeof InsightsSnapshotSchema>;

/** Under 10 sessions a profile is "not enough data". */
export const MIN_PROFILE_SESSIONS = 10;

export function parseSnapshot(value: unknown): InsightsSnapshot | null {
  const parsed = InsightsSnapshotSchema.safeParse(value);
  if (!parsed.success) {
    console.warn("[academy] ignoring an invalid insights snapshot");
    return null;
  }
  return parsed.data;
}
