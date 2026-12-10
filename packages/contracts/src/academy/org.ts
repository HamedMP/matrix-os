import { z } from "zod/v4";
import { AcademyIdSchema, AcademySlugSchema, SkillIdSchema } from "#academy/base";

/**
 * Academy for teams (spec 2796 §9, Figma 86.9–86.12, 86.15). Org admins and team leads see aggregates only;
 * every group with fewer than `MIN_AGGREGATE_GROUP` contributors is hidden (null), never zero. Per-person
 * progress exists only for tracks an admin assigned.
 */
export const MIN_AGGREGATE_GROUP = 5;
const Text = (max: number) => z.string().max(max);
const Timestamp = z.string().datetime();
const Count = z.number().int().nonnegative();
const Pct = z.number().min(0).max(100);
const TrackRef = z.strictObject({ id: AcademySlugSchema, title: Text(60) });

export const AcademyPeriodSchema = z.enum(["week", "month", "quarter"]);
export type AcademyPeriod = z.infer<typeof AcademyPeriodSchema>;

export const RoleGapSchema = z.strictObject({
  role: AcademySlugSchema,
  label: Text(40),
  people: Count,
  gap: z.strictObject({ skill: SkillIdSchema, label: Text(60), neverTriedPct: Pct }).nullable(),
  track: TrackRef.nullable(),
});
export type RoleGap = z.infer<typeof RoleGapSchema>;

export const TeamRowSchema = z.strictObject({
  groupId: AcademyIdSchema,
  name: Text(60),
  people: Count,
  roleLabel: Text(40).nullable(),
  adoptionPct: Pct.nullable(),
  activeWeekly: Count.nullable(),
  topGap: z.strictObject({ label: Text(60), pct: Pct }).nullable(),
  track: TrackRef.nullable(),
}).refine((row) => row.people >= MIN_AGGREGATE_GROUP || (row.adoptionPct === null && row.activeWeekly === null && row.topGap === null), {
  message: "Groups under 5 people carry no numbers",
});
export type TeamRow = z.infer<typeof TeamRowSchema>;

export const TeamOverviewSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("not_enabled"), orgName: Text(80), memberCount: Count }),
  z.strictObject({
    status: z.literal("enabled"),
    orgName: Text(80),
    memberCount: Count,
    period: AcademyPeriodSchema,
    tiles: z.strictObject({
      adoption: z.strictObject({ pct: Pct, deltaPts: z.number().min(-100).max(100) }).nullable(),
      weeklyActive: z.strictObject({ active: Count, total: Count }).nullable(),
      tracksInProgress: z.strictObject({ total: Count, assigned: Count, selfPicked: Count }).nullable(),
      certificates: z.strictObject({ total: Count, thisMonth: Count }).nullable(),
    }),
    roles: z.array(RoleGapSchema).max(12),
    rows: z.array(TeamRowSchema).max(200),
  }),
]);
export type TeamOverview = z.infer<typeof TeamOverviewSchema>;

export const AssignmentTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("role"), role: AcademySlugSchema }),
  z.strictObject({ kind: z.literal("group"), groupId: AcademyIdSchema }),
  z.strictObject({ kind: z.literal("people"), actorIds: z.array(AcademyIdSchema).min(1).max(200) }),
]);
export type AssignmentTarget = z.infer<typeof AssignmentTargetSchema>;

export const AssignmentCreateRequestSchema = z.strictObject({
  trackId: AcademySlugSchema,
  targets: z.array(AssignmentTargetSchema).min(1).max(20),
  dueAt: Timestamp.nullable(),
  note: Text(500),
});
export type AssignmentCreateRequest = z.infer<typeof AssignmentCreateRequestSchema>;

export const AssigneeSchema = z.strictObject({
  actorId: AcademyIdSchema,
  name: Text(80),
  group: Text(60).nullable(),
  status: z.enum(["finished", "in_progress", "not_started"]),
  finishedAt: Timestamp.nullable(),
  lessonsDone: Count,
  lessonCount: z.number().int().positive().max(50),
  certificate: z.boolean(),
});
export type Assignee = z.infer<typeof AssigneeSchema>;

export const RoiMetricSchema = z.strictObject({ id: AcademySlugSchema, label: Text(40), value: Text(20), detail: Text(40) });

export const AssignmentSummarySchema = z.strictObject({
  id: AcademyIdSchema,
  track: TrackRef,
  targetLabel: Text(120),
  dueAt: Timestamp.nullable(),
  counts: z.strictObject({ finished: Count, inProgress: Count, notStarted: Count }),
  people: z.array(AssigneeSchema).max(50),
  morePeople: Count,
  /** People a rabbit nudge would reach (not started or stalled). */
  nudgeable: Count,
  /** Group medians before/after; null under 5 finishers. */
  roi: z.strictObject({ finishers: Count, metrics: z.array(RoiMetricSchema).max(4) }).nullable(),
});
export type AssignmentSummary = z.infer<typeof AssignmentSummarySchema>;

export const PlanWeekSchema = z.strictObject({
  week: z.number().int().positive().max(52),
  title: Text(60),
  meta: Text(80),
  milestone: Text(60),
  cohortPct: Pct.nullable(),
  status: z.enum(["not_started", "in_progress", "done"]),
});

export const EducationPlanSchema = z.strictObject({
  id: AcademyIdSchema,
  name: Text(80),
  weeks: z.number().int().positive().max(52),
  people: Count,
  rows: z.array(PlanWeekSchema).max(52),
  reporting: z.strictObject({ schedule: Text(80), contents: Text(160), neverIncluded: Text(160) }),
  onTrack: z.strictObject({ pct: Pct, people: Count, total: Count }).nullable(),
  milestones: z.strictObject({ done: Count, total: Count, nextAt: Timestamp.nullable() }),
});
export type EducationPlan = z.infer<typeof EducationPlanSchema>;
