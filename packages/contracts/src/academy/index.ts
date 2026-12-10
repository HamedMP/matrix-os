import { z } from "zod/v4";
import { RabbitLookSchema } from "#rabbits/look";
import { AcademyIdSchema, AcademySlugSchema, SkillIdSchema, SKILL_IDS } from "#academy/base";

/**
 * Matrix Academy (spec 2796, Figma section 86). Personal Academy is computed from the owner's own AI
 * usage on their computer; the team view only ever sees coarse, aggregated contributions (5+ people).
 */

export * from "#academy/base";
const Slug = AcademySlugSchema;
const Id = AcademyIdSchema;
const Timestamp = z.string().datetime();
const Text = (max: number) => z.string().max(max);

export const SkillStateSchema = z.enum(["strong", "growing", "never_tried", "losing_time"]);
export type SkillState = z.infer<typeof SkillStateSchema>;

export const SkillRowSchema = z.strictObject({
  id: SkillIdSchema,
  label: Text(60),
  level: z.number().int().min(0).max(5),
  state: SkillStateSchema,
  source: z.enum(["history", "placement"]),
  /** "23× this month · ~41 min": evidence, never transcripts. */
  evidence: Text(120).nullable(),
});
export type SkillRow = z.infer<typeof SkillRowSchema>;

/** Figma 86.2 "Time & tokens". Null until enough history is uploaded. */
export const UsageSummarySchema = z.strictObject({
  tokens: z.number().int().nonnegative(),
  listPriceUsd: z.number().nonnegative(),
  cacheHitPct: z.number().min(0).max(100),
  retryHours: z.number().nonnegative(),
  contextResets: z.number().int().nonnegative(),
  limitHits: z.number().int().nonnegative(),
});
export type UsageSummary = z.infer<typeof UsageSummarySchema>;

export const AcademyProfileSchema = z.strictObject({
  catalogVersion: z.number().int().positive(),
  computedAt: Timestamp,
  windowDays: z.number().int().positive().max(365),
  computerName: Text(64),
  sessionCount: z.number().int().nonnegative(),
  /** Fewer than 10 sessions: "not enough data". */
  enoughData: z.boolean(),
  persona: Text(60).nullable(),
  skills: z.array(SkillRowSchema).max(SKILL_IDS.length),
  sources: z.array(z.strictObject({ source: Text(40), sessions: z.number().int().nonnegative(), uploaded: z.boolean() })).max(16),
  usage: UsageSummarySchema.nullable(),
  /** "Orchestrator", "Night owl", … */
  style: z.array(Text(30)).max(4),
  /** "3 lessons cover 4 of 5 gaps (35 min)." */
  gapPlan: z.strictObject({
    lessonIds: z.array(Slug).min(1).max(10),
    gapsCovered: z.number().int().nonnegative(),
    gapsTotal: z.number().int().positive(),
    minutes: z.number().int().positive(),
  }).nullable(),
});
export type AcademyProfile = z.infer<typeof AcademyProfileSchema>;

export const InsightPickSchema = z.strictObject({
  id: Id,
  title: Text(80),
  detail: Text(80),
  severity: z.enum(["low", "medium", "high"]),
  trackId: Slug,
  lessonId: Slug,
  minutes: z.number().int().positive().max(120),
});
export type InsightPick = z.infer<typeof InsightPickSchema>;

export const TrackSummarySchema = z.strictObject({
  id: Slug,
  version: z.number().int().positive(),
  title: Text(60),
  blurb: Text(80),
  roles: z.array(Text(40)).max(8),
  lessonCount: z.number().int().positive().max(50),
  lessonsDone: z.number().int().nonnegative(),
  estimate: Text(20),
  /** Extra line after lessons and estimate: "rabbit tutor", "no code needed". */
  meta: Text(40).nullable(),
  tag: Text(30).nullable(),
});
export type TrackSummary = z.infer<typeof TrackSummarySchema>;

export const StreakSchema = z.strictObject({
  current: z.number().int().nonnegative(),
  best: z.number().int().nonnegative(),
  freezes: z.number().int().min(0).max(2),
  /** Mon..Sun of this week. */
  week: z.array(z.enum(["done", "missed", "today", "future"])).length(7),
});

export const TutorSchema = z.strictObject({
  name: Text(40),
  computerName: Text(64),
  look: RabbitLookSchema,
  tip: Text(120).nullable(),
});

export const AcademyHomeSchema = z.strictObject({
  today: z.strictObject({
    lessonId: Slug, trackId: Slug, title: Text(80), minutes: z.number().int().positive(), position: Text(20), why: Text(120),
    /** The project the throwaway worktree is cut from; null uses the sample repo. */
    project: Text(64).nullable(),
  }).nullable(),
  stats: z.strictObject({ lessonsDone: z.number().int().nonnegative(), lessonsThisWeek: z.number().int().nonnegative(), findingsFixed: z.number().int().nonnegative(), findingsTotal: z.number().int().nonnegative(), hoursBackPerWeek: z.number().nonnegative().nullable() }),
  streak: StreakSchema,
  picks: z.array(InsightPickSchema).max(6),
  tracks: z.array(TrackSummarySchema).max(24),
  /** All tracks in the catalog ("See all 12"). */
  trackTotal: z.number().int().nonnegative(),
  skillCounts: z.partialRecord(SkillStateSchema, z.number().int().nonnegative()),
  sessionCount: z.number().int().nonnegative(),
  tutor: TutorSchema.nullable(),
  /** False until history or the placement exists (86.6 "No usage data"). */
  hasData: z.boolean(),
  /** The placement lesson offered while there is no data. */
  placement: z.strictObject({ trackId: Slug, lessonId: Slug }).nullable(),
  /** Seasonal banner (Matrix Advent). */
  advent: z.strictObject({ text: Text(80), url: z.string().url().max(256) }).nullable(),
  /** The last insights refresh failed; the last good profile stays. */
  refreshFailed: z.boolean(),
});
export type AcademyHome = z.infer<typeof AcademyHomeSchema>;

export const LessonSchema = z.strictObject({
  id: Slug,
  trackId: Slug,
  title: Text(80),
  mins: z.number().int().positive().max(120),
  /** "exercise in your repo", "2+ subagents, tests pass". */
  summary: Text(80),
  body: Text(8_000),
  keyIdea: Text(200).nullable(),
  task: Text(200).nullable(),
  points: z.number().int().nonnegative().max(100),
  hints: z.array(Text(200)).max(5),
  /** What the check verifies, in plain words. */
  checks: z.array(Text(80)).max(10),
  skills: z.array(SkillIdSchema).max(4),
  doneFromHistory: z.boolean(),
  doneAt: Timestamp.nullable(),
  state: z.enum(["locked", "not_started", "in_progress", "done"]),
});
export type Lesson = z.infer<typeof LessonSchema>;

export const PracticeProjectSchema = z.strictObject({ id: Text(256), name: Text(64), branch: Text(64), computerName: Text(64) });
export type PracticeProject = z.infer<typeof PracticeProjectSchema>;

export const TrackDetailSchema = z.strictObject({
  track: TrackSummarySchema,
  lessons: z.array(LessonSchema).max(50),
  /** "Matched: 212 prompts · subagents gap · L1–2 skipped." */
  why: Text(160),
  lastActivityAt: Timestamp.nullable(),
  streakDays: z.number().int().nonnegative(),
  projects: z.array(PracticeProjectSchema).max(50),
  certificate: z.boolean(),
});
export type TrackDetail = z.infer<typeof TrackDetailSchema>;

export const CheckResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("passed"), points: z.number().int().nonnegative(),
    criteria: z.array(Text(80)).max(10),
    tutorNote: Text(160).nullable(),
  }),
  z.strictObject({ status: z.literal("failed"), failedCriteria: z.array(Text(160)).min(1).max(10) }),
  /** Not a failure and no points ("Check couldn't run"). */
  z.strictObject({ status: z.literal("couldnt_run") }),
]);
export type CheckResult = z.infer<typeof CheckResultSchema>;

export const LessonStartRequestSchema = z.strictObject({
  lessonId: Slug,
  computerId: z.string().min(1).max(128),
  /** Null uses the sample repo. */
  project: z.string().max(256).nullable(),
});
export type LessonStartRequest = z.infer<typeof LessonStartRequestSchema>;

export const ExerciseRunSchema = z.strictObject({
  id: Id,
  lessonId: Slug,
  trackId: Slug,
  computerId: z.string().min(1).max(128),
  project: Text(64).nullable(),
  worktree: Text(512),
  branch: z.string().regex(/^academy\/[a-z0-9_-]{1,64}-\d{1,4}$/),
  status: z.enum(["starting", "running", "checking", "kept", "discarded", "expired"]),
  lastCheck: CheckResultSchema.nullable(),
  expiresAt: Timestamp,
});
export type ExerciseRun = z.infer<typeof ExerciseRunSchema>;

export const CertificateImpactSchema = z.strictObject({ label: Text(40), before: Text(30), after: Text(30) });

export const CertificateSchema = z.strictObject({
  id: Id,
  trackId: Slug,
  trackTitle: Text(60),
  trackVersion: z.number().int().positive(),
  holderName: Text(80),
  lessonCount: z.number().int().positive().max(50),
  issuedAt: Timestamp,
  state: z.enum(["private", "published", "revoked"]),
  /** Set only while published: the platform verify page for a 128-bit random slug. */
  verifyUrl: z.string().url().max(512).nullable(),
  /** 30-day history impact (Figma 86.7). Private to the owner; never on the public page. */
  impact: z.array(CertificateImpactSchema).max(8),
});
export type Certificate = z.infer<typeof CertificateSchema>;

/** What the public `/cert/<slug>` page shows: only what the owner chose to publish. */
export const PublicCertificateSchema = z.strictObject({
  holderName: Text(80),
  trackTitle: Text(60),
  trackVersion: z.number().int().positive(),
  lessonCount: z.number().int().positive().max(50),
  issuedAt: Timestamp,
});
export type PublicCertificate = z.infer<typeof PublicCertificateSchema>;

export const AcademySettingsSchema = z.strictObject({
  tutorEnabled: z.boolean(),
  /** Team contribution is on by default with opt-out. */
  contributeToTeam: z.boolean(),
  revision: z.number().int().nonnegative(),
});
export type AcademySettings = z.infer<typeof AcademySettingsSchema>;

export const AcademySettingsPutSchema = z.strictObject({
  tutorEnabled: z.boolean(),
  contributeToTeam: z.boolean(),
  baseRevision: z.number().int().nonnegative(),
});

/** First run (Figma 86.5): local agent history the owner can upload to their Matrix computer. */
export const HISTORY_GOALS = ["engineer", "product_manager", "data_scientist", "commercial", "curious"] as const;
export const HistoryGoalSchema = z.enum(HISTORY_GOALS);
export type HistoryGoal = z.infer<typeof HistoryGoalSchema>;

export const HistorySourceSchema = z.strictObject({
  id: Slug,
  label: Text(40),
  sessions: z.number().int().nonnegative(),
  since: Timestamp.nullable(),
  bytes: z.number().int().nonnegative(),
  selected: z.boolean(),
});
export type HistorySource = z.infer<typeof HistorySourceSchema>;

export const HistoryUploadSchema = z.strictObject({
  state: z.enum(["idle", "uploading", "analyzing", "ready", "failed"]),
  pct: z.number().int().min(0).max(100),
  etaMinutes: z.number().int().nonnegative().nullable(),
  computerName: Text(64),
});
export type HistoryUpload = z.infer<typeof HistoryUploadSchema>;

export const HistoryUploadRequestSchema = z.strictObject({
  sources: z.array(Slug).min(1).max(8),
  goal: HistoryGoalSchema,
});
export type HistoryUploadRequest = z.infer<typeof HistoryUploadRequestSchema>;

export const AcademyErrorCodeSchema = z.enum(["not_found", "forbidden", "unavailable", "invalid_request", "conflict", "worktree_failed", "publish_failed"]);
export type AcademyErrorCode = z.infer<typeof AcademyErrorCodeSchema>;

export * from "#academy/org";
export * from "#academy/workshops";
export * from "#academy/catalog";
