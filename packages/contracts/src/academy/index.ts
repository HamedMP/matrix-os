import { z } from "zod/v4";

/**
 * Matrix Academy (spec 2796, Figma section 86). Personal Academy is computed from the owner's own AI
 * usage on their computer; the team view only ever sees coarse, aggregated contributions (5+ people).
 */

const Slug = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const Id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const Timestamp = z.string().datetime();

export const SKILL_CATALOG_VERSION = 1;
export const SKILL_IDS = [
  "plan_mode", "subagents", "mcp_tools", "skills", "failure_recovery", "context", "tests_before_done", "permission_profiles",
  "session_reuse", "model_choice", "project_instructions", "clear_briefs", "multi_harness",
] as const;
export const SkillIdSchema = z.enum(SKILL_IDS);
export type SkillId = z.infer<typeof SkillIdSchema>;

export const SkillStateSchema = z.enum(["strong", "growing", "never_tried", "losing_time"]);
export type SkillState = z.infer<typeof SkillStateSchema>;

export const SkillRowSchema = z.strictObject({
  id: SkillIdSchema,
  label: z.string().max(60),
  level: z.number().int().min(0).max(5),
  state: SkillStateSchema,
  source: z.enum(["history", "placement"]),
  /** "23× this month · ~41 min": evidence, never transcripts. */
  evidence: z.string().max(120).nullable(),
});
export type SkillRow = z.infer<typeof SkillRowSchema>;

export const AcademyProfileSchema = z.strictObject({
  catalogVersion: z.number().int().positive(),
  computedAt: Timestamp,
  sessionCount: z.number().int().nonnegative(),
  /** Fewer than 10 sessions: "not enough data". */
  enoughData: z.boolean(),
  persona: z.string().max(60).nullable(),
  skills: z.array(SkillRowSchema).max(SKILL_IDS.length),
  sources: z.array(z.strictObject({ source: z.string().max(40), sessions: z.number().int().nonnegative() })).max(16),
});
export type AcademyProfile = z.infer<typeof AcademyProfileSchema>;

export const InsightPickSchema = z.strictObject({
  id: Id,
  title: z.string().max(80),
  detail: z.string().max(80),
  severity: z.enum(["low", "medium", "high"]),
  lessonId: Slug,
  minutes: z.number().int().positive().max(120),
});
export type InsightPick = z.infer<typeof InsightPickSchema>;

export const TrackSummarySchema = z.strictObject({
  id: Slug,
  version: z.number().int().positive(),
  title: z.string().max(60),
  blurb: z.string().max(80),
  roles: z.array(z.string().max(40)).max(8),
  lessonCount: z.number().int().positive().max(50),
  lessonsDone: z.number().int().nonnegative(),
  estimate: z.string().max(20),
  tag: z.string().max(30).nullable(),
});
export type TrackSummary = z.infer<typeof TrackSummarySchema>;

export const StreakSchema = z.strictObject({
  current: z.number().int().nonnegative(),
  best: z.number().int().nonnegative(),
  freezes: z.number().int().min(0).max(2),
  /** Mon..Sun of this week. */
  week: z.array(z.enum(["done", "missed", "today", "future"])).length(7),
});

export const AcademyHomeSchema = z.strictObject({
  today: z.strictObject({ lessonId: Slug, trackId: Slug, title: z.string().max(80), minutes: z.number().int().positive(), position: z.string().max(20), why: z.string().max(120) }).nullable(),
  stats: z.strictObject({ lessonsDone: z.number().int().nonnegative(), lessonsThisWeek: z.number().int().nonnegative(), findingsFixed: z.number().int().nonnegative(), findingsTotal: z.number().int().nonnegative(), hoursBackPerWeek: z.number().nonnegative().nullable() }),
  streak: StreakSchema,
  picks: z.array(InsightPickSchema).max(6),
  tracks: z.array(TrackSummarySchema).max(24),
  skillCounts: z.partialRecord(SkillStateSchema, z.number().int().nonnegative()),
  sessionCount: z.number().int().nonnegative(),
  tutor: z.strictObject({ name: z.string().max(40), computerName: z.string().max(64), tip: z.string().max(120).nullable() }).nullable(),
  /** False until history or the placement exists (86.6 "No usage data"). */
  hasData: z.boolean(),
  /** The last insights refresh failed; the last good profile stays. */
  refreshFailed: z.boolean(),
});
export type AcademyHome = z.infer<typeof AcademyHomeSchema>;

export const LessonSchema = z.strictObject({
  id: Slug,
  trackId: Slug,
  title: z.string().max(80),
  mins: z.number().int().positive().max(120),
  body: z.string().max(8_000),
  skills: z.array(SkillIdSchema).max(4),
  doneFromHistory: z.boolean(),
  state: z.enum(["not_started", "in_progress", "done"]),
});
export type Lesson = z.infer<typeof LessonSchema>;

export const TrackDetailSchema = z.strictObject({ track: TrackSummarySchema, lessons: z.array(LessonSchema).max(50), why: z.string().max(160) });
export type TrackDetail = z.infer<typeof TrackDetailSchema>;

export const CheckResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("passed"), points: z.number().int().nonnegative() }),
  z.strictObject({ status: z.literal("failed"), failedCriteria: z.array(z.string().max(160)).min(1).max(10) }),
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
  computerId: z.string().min(1).max(128),
  worktree: z.string().max(512),
  branch: z.string().regex(/^academy\/[a-z0-9_-]{1,64}-[a-z0-9_-]{1,64}-\d{1,4}$/),
  status: z.enum(["starting", "running", "checking", "kept", "discarded", "expired"]),
  lastCheck: CheckResultSchema.nullable(),
  expiresAt: Timestamp,
});
export type ExerciseRun = z.infer<typeof ExerciseRunSchema>;

export const CertificateSchema = z.strictObject({
  id: Id,
  trackId: Slug,
  trackTitle: z.string().max(60),
  trackVersion: z.number().int().positive(),
  issuedAt: Timestamp,
  state: z.enum(["private", "published", "revoked"]),
  /** Set only while published: `/cert/<slug>` (128-bit random slug). */
  verifyUrl: z.string().url().max(512).nullable(),
});
export type Certificate = z.infer<typeof CertificateSchema>;

export const AcademySettingsSchema = z.strictObject({
  tutorEnabled: z.boolean(),
  /** Team contribution is on by default with opt-out. */
  contributeToTeam: z.boolean(),
  revision: z.number().int().nonnegative(),
});
export type AcademySettings = z.infer<typeof AcademySettingsSchema>;

/** Team view (86.9). Every cell with fewer than 5 contributors is null ("Too few people to show"). */
export const MIN_AGGREGATE_GROUP = 5;
export const TeamRowSchema = z.strictObject({
  groupId: Id,
  name: z.string().max(60),
  people: z.number().int().nonnegative(),
  adoptionPct: z.number().min(0).max(100).nullable(),
  lessonsPerPerson: z.number().nonnegative().nullable(),
  topGap: SkillIdSchema.nullable(),
});
export type TeamRow = z.infer<typeof TeamRowSchema>;

export const TeamOverviewSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("not_enabled") }),
  z.strictObject({
    status: z.literal("enabled"),
    period: z.enum(["week", "month", "quarter"]),
    totals: z.strictObject({ people: z.number().int().nonnegative(), activePct: z.number().min(0).max(100).nullable(), certificates: z.number().int().nonnegative().nullable() }),
    rows: z.array(TeamRowSchema).max(200),
  }),
]);
export type TeamOverview = z.infer<typeof TeamOverviewSchema>;

export const AssignmentCreateRequestSchema = z.strictObject({
  trackId: Slug,
  target: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("role"), role: z.string().max(40) }),
    z.strictObject({ kind: z.literal("group"), groupId: Id }),
    z.strictObject({ kind: z.literal("people"), actorIds: z.array(Id).min(1).max(200) }),
  ]),
  dueAt: Timestamp.nullable(),
  note: z.string().max(500),
});
export type AssignmentCreateRequest = z.infer<typeof AssignmentCreateRequestSchema>;

export const AcademyErrorCodeSchema = z.enum(["not_found", "forbidden", "unavailable", "invalid_request", "conflict", "worktree_failed", "publish_failed"]);
export type AcademyErrorCode = z.infer<typeof AcademyErrorCodeSchema>;
