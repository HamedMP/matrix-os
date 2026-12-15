import { z } from "zod/v4";
import { ProgrammeIdSchema } from "./ids.js";

export const PROGRAMME_LIMITS = {
  /** Programmes per owner (archived included), so owner-wide reads are complete. */
  programmesPerOwnerMax: 1_000,
  titleMax: 120,
  purposeMax: 1_000,
  teamsMax: 20,
  teamNameMax: 60,
  weeksMin: 1,
  weeksMax: 26,
  listPageMax: 100,
} as const;

const trimmed = (max: number) => z.string().trim().min(1).max(max);

export const TeamNameSchema = trimmed(PROGRAMME_LIMITS.teamNameMax).regex(/^[^\u0000-\u001f<>]+$/, "invalid team name");

export const ProgrammeTeamsSchema = z
  .array(TeamNameSchema)
  .min(1)
  .max(PROGRAMME_LIMITS.teamsMax)
  .refine((teams) => new Set(teams.map((team) => team.toLowerCase())).size === teams.length, "teams must be unique");

export const ProgrammeWeeksSchema = z.number().int().min(PROGRAMME_LIMITS.weeksMin).max(PROGRAMME_LIMITS.weeksMax);

export const CreateProgrammeRequestSchema = z.strictObject({
  title: trimmed(PROGRAMME_LIMITS.titleMax),
  purpose: z.string().trim().max(PROGRAMME_LIMITS.purposeMax).default(""),
  teams: ProgrammeTeamsSchema,
  weeks: ProgrammeWeeksSchema,
});
export type CreateProgrammeRequest = z.input<typeof CreateProgrammeRequestSchema>;

export const UpdateProgrammeRequestSchema = z
  .strictObject({
    baseRevision: z.number().int().positive(),
    title: trimmed(PROGRAMME_LIMITS.titleMax).optional(),
    purpose: z.string().trim().max(PROGRAMME_LIMITS.purposeMax).optional(),
    teams: ProgrammeTeamsSchema.optional(),
    weeks: ProgrammeWeeksSchema.optional(),
    status: z.enum(["active", "archived"]).optional(),
  })
  .refine(
    (body) => body.title !== undefined || body.purpose !== undefined || body.teams !== undefined || body.weeks !== undefined || body.status !== undefined,
    "nothing to update",
  );
export type UpdateProgrammeRequest = z.infer<typeof UpdateProgrammeRequestSchema>;

/** Where the programme's data lives: the company computer (WS-11), else its creator's computer. */
export const ProgrammeHostSchema = z.strictObject({
  kind: z.enum(["org_computer", "creator_computer"]),
  label: z.string().min(1).max(120),
});

export const PROGRAMME_RABBIT_ROLES = ["interviewer", "analyst", "writer"] as const;
export const ProgrammeRabbitRoleSchema = z.enum(PROGRAMME_RABBIT_ROLES);
export type ProgrammeRabbitRole = z.infer<typeof ProgrammeRabbitRoleSchema>;

/** Built-in persona names used when WS-6 is off or before a hatch finishes. */
export const BUILTIN_PROGRAMME_RABBITS: Record<ProgrammeRabbitRole, { name: string; title: string }> = {
  interviewer: { name: "Tully", title: "Interviewer" },
  analyst: { name: "Ledger", title: "Analyst" },
  writer: { name: "Quill", title: "Writer" },
};

export const RabbitHatchStateSchema = z.enum(["builtin", "pending", "hatched", "failed"]);

export const RabbitWorkStatusSchema = z.enum(["idle", "working", "needs_you"]);

export const ProgrammeRabbitSchema = z.strictObject({
  role: ProgrammeRabbitRoleSchema,
  name: z.string().min(1).max(60),
  rabbitId: z.string().max(128).nullable(),
  draftId: z.string().max(128).nullable(),
  hatch: RabbitHatchStateSchema,
  status: RabbitWorkStatusSchema,
  /** Timestamped activity line; stale after 2 min (UI). */
  activity: z.strictObject({ text: z.string().max(200), at: z.iso.datetime() }).nullable(),
});
export type ProgrammeRabbit = z.infer<typeof ProgrammeRabbitSchema>;

export const ProgrammeStatusSchema = z.enum(["active", "archived"]);

export const ProgrammeSchema = z.strictObject({
  id: ProgrammeIdSchema,
  title: z.string().min(1).max(PROGRAMME_LIMITS.titleMax),
  purpose: z.string().max(PROGRAMME_LIMITS.purposeMax),
  teams: z.array(z.string()).max(PROGRAMME_LIMITS.teamsMax),
  weeks: ProgrammeWeeksSchema,
  status: ProgrammeStatusSchema,
  host: ProgrammeHostSchema,
  revision: z.number().int().positive(),
  startedAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Programme = z.infer<typeof ProgrammeSchema>;

export const ProgrammeListSchema = z.strictObject({
  items: z.array(ProgrammeSchema).max(PROGRAMME_LIMITS.listPageMax),
  nextCursor: z.string().nullable(),
});

export const ProgrammeDetailSchema = z.strictObject({
  programme: ProgrammeSchema,
  rabbits: z.array(ProgrammeRabbitSchema).max(3),
});
export type ProgrammeDetail = z.infer<typeof ProgrammeDetailSchema>;

/** 1-based programme week, clamped to the plan. */
export function programmeWeek(startedAt: string, weeks: number, now: Date): number {
  const elapsed = now.getTime() - Date.parse(startedAt);
  const week = Math.floor(Math.max(0, elapsed) / (7 * 24 * 60 * 60 * 1000)) + 1;
  return Math.min(Math.max(week, 1), weeks);
}
