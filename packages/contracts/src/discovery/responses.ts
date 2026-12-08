import { z } from "zod/v4";
import { discoveryIdSchema, ParticipantIdSchema } from "./ids.js";
import { InviteeSchema } from "./interview.js";
import { QUESTIONNAIRE_LIMITS, QuestionSummarySchema } from "./questionnaire.js";

/** R16: people asked to answer a questionnaire, their reminders, and k-anonymous breakdowns. */
export const QUESTIONNAIRE_PEOPLE_LIMITS = {
  invitesPerRequestMax: 100,
  invitesPerProgrammeMax: 5_000,
  messageMax: 1_000,
  remindMaxPerPerson: 2,
  remindMinGapMs: 24 * 60 * 60 * 1000,
} as const;

export const QuestionnaireInvitationIdSchema = discoveryIdSchema("questionnaireInvitation");

export const QuestionnaireInviteBatchSchema = z.strictObject({
  people: z.array(InviteeSchema).min(1).max(QUESTIONNAIRE_PEOPLE_LIMITS.invitesPerRequestMax),
  message: z.string().trim().max(QUESTIONNAIRE_PEOPLE_LIMITS.messageMax).default(""),
});
export type QuestionnaireInviteBatch = z.input<typeof QuestionnaireInviteBatchSchema>;

/**
 * `delivered` counts messages a configured channel accepted; `notDelivered` counts the rest
 * (no channel configured, or the send failed). The invitation exists either way.
 */
const DeliverySchema = { delivered: z.number().int().nonnegative(), notDelivered: z.number().int().nonnegative() };

export const QuestionnaireInviteResultSchema = z.strictObject({
  added: z.number().int().nonnegative(),
  alreadyInvited: z.number().int().nonnegative(),
  ...DeliverySchema,
});
export type QuestionnaireInviteResult = z.infer<typeof QuestionnaireInviteResultSchema>;

export const QuestionnairePersonStatusSchema = z.enum(["not_started", "in_progress", "done"]);
export type QuestionnairePersonStatus = z.infer<typeof QuestionnairePersonStatusSchema>;

export const QuestionnaireRemindStateSchema = z.enum(["ok", "limit", "too_soon", "not_open", "not_invited"]);
export type QuestionnaireRemindState = z.infer<typeof QuestionnaireRemindStateSchema>;

/** What the organiser sees about one person: who, and how far they are. Never an answer. */
export const QuestionnairePersonSchema = z.strictObject({
  participantId: ParticipantIdSchema,
  /** Null when the person started on their own without being invited (they cannot be reminded). */
  invitationId: QuestionnaireInvitationIdSchema.nullable(),
  kind: z.enum(["member", "external"]),
  displayName: z.string().max(120),
  roleLabel: z.string().max(60),
  teamLabel: z.string().max(60),
  status: QuestionnairePersonStatusSchema,
  answered: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  remindCount: z.number().int().min(0).max(QUESTIONNAIRE_PEOPLE_LIMITS.remindMaxPerPerson),
  invitedAt: z.iso.datetime().nullable(),
  lastRemindedAt: z.iso.datetime().nullable(),
  remind: QuestionnaireRemindStateSchema,
});
export type QuestionnairePerson = z.infer<typeof QuestionnairePersonSchema>;

export const QuestionnairePeopleSchema = z.strictObject({
  items: z.array(QuestionnairePersonSchema).max(QUESTIONNAIRE_PEOPLE_LIMITS.invitesPerProgrammeMax * 2),
  counts: z.strictObject({ not_started: z.number().int().nonnegative(), in_progress: z.number().int().nonnegative(), done: z.number().int().nonnegative() }),
});
export type QuestionnairePeople = z.infer<typeof QuestionnairePeopleSchema>;

export const QuestionnaireRemindRequestSchema = z.strictObject({
  invitationIds: z.array(QuestionnaireInvitationIdSchema).min(1).max(QUESTIONNAIRE_PEOPLE_LIMITS.invitesPerRequestMax),
});
export const QuestionnaireRemindResultSchema = z.strictObject({
  reminded: z.array(QuestionnaireInvitationIdSchema),
  skipped: z.array(z.strictObject({ id: QuestionnaireInvitationIdSchema, reason: z.enum(["limit", "too_soon", "not_open", "not_found"]) })),
  ...DeliverySchema,
});
export type QuestionnaireRemindResult = z.infer<typeof QuestionnaireRemindResultSchema>;

/** Who can be reminded: invited, not done, under the cap, and 24 h since the invite or the last reminder. */
export function questionnaireRemindState(
  row: { invited: boolean; done: boolean; open: boolean; remindCount: number; lastRemindedAt: string | null; invitedAt: string | null },
  now: Date,
): QuestionnaireRemindState {
  if (!row.invited || !row.invitedAt) return "not_invited";
  if (row.done || !row.open) return "not_open";
  if (row.remindCount >= QUESTIONNAIRE_PEOPLE_LIMITS.remindMaxPerPerson) return "limit";
  return now.getTime() - Date.parse(row.lastRemindedAt ?? row.invitedAt) < QUESTIONNAIRE_PEOPLE_LIMITS.remindMinGapMs ? "too_soon" : "ok";
}

export const BreakdownBySchema = z.enum(["team", "role"]);
export type BreakdownBy = z.infer<typeof BreakdownBySchema>;

/**
 * Summaries per team or role (R12, R16). A group with fewer than 3 respondents is withheld.
 * When the withheld people together are fewer than 3, the smallest shown group is withheld
 * too, so nobody's answers can be worked out by subtracting the groups from the total.
 */
export const QuestionnaireBreakdownSchema = z.strictObject({
  by: BreakdownBySchema,
  minGroupSize: z.literal(QUESTIONNAIRE_LIMITS.breakdownMin),
  groups: z.array(z.strictObject({
    label: z.string().max(60),
    respondents: z.number().int().min(QUESTIONNAIRE_LIMITS.breakdownMin),
    summaries: z.array(QuestionSummarySchema).max(QUESTIONNAIRE_LIMITS.questionsMax),
  })).max(5_000),
  /** How many groups are not shown because they are too small. */
  withheldGroups: z.number().int().nonnegative(),
});
export type QuestionnaireBreakdown = z.infer<typeof QuestionnaireBreakdownSchema>;

export const QuestionnaireBreakdownQuerySchema = z.strictObject({ by: BreakdownBySchema });

/** Submitting is sharing; the person may opt in to show their name on the export (default off). */
export const SubmitQuestionnaireRequestSchema = z.strictObject({ showName: z.boolean().default(false) });
