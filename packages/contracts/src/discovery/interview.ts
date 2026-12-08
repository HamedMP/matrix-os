import { z } from "zod/v4";
import { InterviewIdSchema, InvitationIdSchema, ProgrammeIdSchema } from "./ids.js";

export const INTERVIEW_LIMITS = {
  /** Interviews per programme (archived included), so one page always lists them all. */
  interviewsPerProgrammeMax: 100,
  titleMax: 120,
  purposeMax: 500,
  goalsMax: 10,
  goalMax: 200,
  topicsMax: 12,
  topicTitleMax: 120,
  questionsPerTopicMax: 8,
  questionMax: 300,
  topicsJsonMaxBytes: 64 * 1024,
  minutesMin: 5,
  minutesMax: 30,
  invitesPerRequestMax: 100,
  invitesPerProgrammeMax: 5_000,
  messageMax: 1_000,
  remindMaxPerPerson: 2,
  remindMinGapMs: 24 * 60 * 60 * 1000,
} as const;

/** WS-14 personas (`voice.capabilities().talk.personas`); provider and model are never shown. */
export const DEFAULT_VOICE_PERSONAS = ["Juniper", "Sage", "Ember", "Atlas"] as const;
export const VoicePersonaSchema = z.string().trim().min(1).max(40).regex(/^[A-Za-z][A-Za-z ]{0,39}$/);

export const INTERVIEW_LANGUAGES = ["en", "de", "sv", "fr", "es", "nl", "it", "pt"] as const;
export const INTERVIEW_LANGUAGE_LABELS: Record<(typeof INTERVIEW_LANGUAGES)[number], string> = {
  en: "English", de: "German", sv: "Swedish", fr: "French", es: "Spanish", nl: "Dutch", it: "Italian", pt: "Portuguese",
};

export const InterviewStyleSchema = z.enum(["structured", "hybrid", "chatty"]);

export const TopicSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
  title: z.string().trim().min(1).max(INTERVIEW_LIMITS.topicTitleMax),
  required: z.boolean(),
  questions: z.array(z.string().trim().min(1).max(INTERVIEW_LIMITS.questionMax)).max(INTERVIEW_LIMITS.questionsPerTopicMax),
});
export type Topic = z.infer<typeof TopicSchema>;

const uniqueTopicIds = (topics: Topic[]) => new Set(topics.map((topic) => topic.id)).size === topics.length;
const topicsWithinBytes = (topics: Topic[]) => new TextEncoder().encode(JSON.stringify(topics)).length <= INTERVIEW_LIMITS.topicsJsonMaxBytes;

/** Required topics are asked first, keeping each group's order. */
export function orderTopics(topics: readonly Topic[]): Topic[] {
  return [...topics.filter((topic) => topic.required), ...topics.filter((topic) => !topic.required)];
}

export const InterviewerSchema = z.strictObject({
  name: z.string().trim().min(1).max(40),
  persona: VoicePersonaSchema.nullable(),
  style: InterviewStyleSchema,
  maxMinutes: z.number().int().min(INTERVIEW_LIMITS.minutesMin).max(INTERVIEW_LIMITS.minutesMax),
  language: z.enum(INTERVIEW_LANGUAGES),
});
export type Interviewer = z.infer<typeof InterviewerSchema>;

export const InterviewPrivacySchema = z.strictObject({
  /** Locked on (R4): nothing reaches the programme before the person shares. */
  employeeReviewsTranscript: z.literal(true),
  keepAudioOnHost: z.boolean(),
});

export const InterviewAudienceSchema = z.strictObject({
  teams: z.array(z.string().trim().min(1).max(60)).max(20),
  publicLink: z.boolean(),
});

const GoalSchema = z.string().trim().min(1).max(INTERVIEW_LIMITS.goalMax);

/** A saved draft may be incomplete; publishing requires `PublishableInterviewSchema`. */
export const InterviewDraftSchema = z.strictObject({
  title: z.string().trim().max(INTERVIEW_LIMITS.titleMax),
  purpose: z.string().trim().max(INTERVIEW_LIMITS.purposeMax),
  goals: z.array(GoalSchema).max(INTERVIEW_LIMITS.goalsMax),
  audience: InterviewAudienceSchema,
  topics: z.array(TopicSchema).max(INTERVIEW_LIMITS.topicsMax).refine(uniqueTopicIds, "topic ids must be unique").refine(topicsWithinBytes, "topics too large"),
  interviewer: InterviewerSchema,
  privacy: InterviewPrivacySchema,
});
export type InterviewDraft = z.infer<typeof InterviewDraftSchema>;

export const PublishableInterviewSchema = InterviewDraftSchema.extend({
  title: z.string().trim().min(1).max(INTERVIEW_LIMITS.titleMax),
  goals: z.array(GoalSchema).min(1).max(INTERVIEW_LIMITS.goalsMax),
  topics: z.array(TopicSchema).min(1).max(INTERVIEW_LIMITS.topicsMax).refine(uniqueTopicIds).refine(topicsWithinBytes),
});

/** Why a draft cannot be published yet, in wizard-step order. */
export function publishBlockers(draft: InterviewDraft): Array<"basics" | "goals" | "topics"> {
  const blockers: Array<"basics" | "goals" | "topics"> = [];
  if (!draft.title.trim()) blockers.push("basics");
  if (draft.goals.length === 0) blockers.push("goals");
  if (draft.topics.length === 0) blockers.push("topics");
  return blockers;
}

export function defaultInterviewDraft(teams: readonly string[]): InterviewDraft {
  return {
    title: "",
    purpose: "",
    goals: [],
    audience: { teams: [...teams], publicLink: false },
    topics: [],
    interviewer: { name: "Tully", persona: DEFAULT_VOICE_PERSONAS[0], style: "hybrid", maxMinutes: 15, language: "en" },
    privacy: { employeeReviewsTranscript: true, keepAudioOnHost: true },
  };
}

export const InterviewStatusSchema = z.enum(["draft", "published", "archived"]);

export const InvitationStatusSchema = z.enum(["invited", "in_progress", "done", "declined", "abandoned", "expired"]);
export type InvitationStatus = z.infer<typeof InvitationStatusSchema>;

export const InvitationCountsSchema = z.strictObject({
  invited: z.number().int().nonnegative(),
  in_progress: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  declined: z.number().int().nonnegative(),
  abandoned: z.number().int().nonnegative(),
  expired: z.number().int().nonnegative(),
});
export type InvitationCounts = z.infer<typeof InvitationCountsSchema>;

export const InterviewSchema = z.strictObject({
  id: InterviewIdSchema,
  programmeId: ProgrammeIdSchema,
  status: InterviewStatusSchema,
  revision: z.number().int().positive(),
  draft: InterviewDraftSchema,
  counts: InvitationCountsSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  publishedAt: z.iso.datetime().nullable(),
});
export type Interview = z.infer<typeof InterviewSchema>;

export const InterviewListSchema = z.strictObject({ items: z.array(InterviewSchema).max(100), nextCursor: z.string().nullable() });

export const CreateInterviewRequestSchema = z.strictObject({ draft: InterviewDraftSchema });
export const UpdateInterviewRequestSchema = z.strictObject({ baseRevision: z.number().int().positive(), draft: InterviewDraftSchema });
export const InterviewTransitionRequestSchema = z.strictObject({ baseRevision: z.number().int().positive() });

const LabelSchema = z.string().trim().max(60);
const EmailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const InviteeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("member"), actorId: z.string().min(1).max(128), displayName: z.string().trim().min(1).max(120), roleLabel: LabelSchema, teamLabel: LabelSchema }),
  z.strictObject({ kind: z.literal("external"), email: EmailSchema, displayName: z.string().trim().max(120).optional(), roleLabel: LabelSchema, teamLabel: LabelSchema }),
]);
export type Invitee = z.infer<typeof InviteeSchema>;

export const InvitationBatchSchema = z.strictObject({
  people: z.array(InviteeSchema).min(1).max(INTERVIEW_LIMITS.invitesPerRequestMax),
  message: z.string().trim().max(INTERVIEW_LIMITS.messageMax).default(""),
  dueAt: z.iso.date().nullable().default(null),
});
export type InvitationBatch = z.input<typeof InvitationBatchSchema>;

/**
 * What the organiser sees about one invitation: who and where they are, never
 * what they said. `progress` is coarse metadata ("Paused at 6 min").
 */
export const InvitationRowSchema = z.strictObject({
  id: InvitationIdSchema,
  participant: z.strictObject({ kind: z.enum(["member", "external"]), displayName: z.string().max(120), roleLabel: z.string().max(60), teamLabel: z.string().max(60) }),
  status: InvitationStatusSchema,
  progress: z.string().max(80).nullable(),
  remindCount: z.number().int().min(0).max(INTERVIEW_LIMITS.remindMaxPerPerson),
  invitedAt: z.iso.datetime(),
  lastRemindedAt: z.iso.datetime().nullable(),
  dueAt: z.iso.date().nullable(),
});
export type InvitationRow = z.infer<typeof InvitationRowSchema>;

export const InvitationListSchema = z.strictObject({ items: z.array(InvitationRowSchema).max(INTERVIEW_LIMITS.invitesPerProgrammeMax), counts: InvitationCountsSchema });

const count = z.number().int().nonnegative();
/**
 * `added` invitations are stored. `delivered` of them were accepted by an inbox or mailer;
 * `notDelivered` were not (none is connected, or the send failed). delivered + notDelivered = added.
 */
export const InvitationBatchResultSchema = z.strictObject({ added: count, alreadyInvited: count, delivered: count, notDelivered: count });
export type InvitationBatchResult = z.infer<typeof InvitationBatchResultSchema>;

export const RemindRequestSchema = z.strictObject({ invitationIds: z.array(InvitationIdSchema).min(1).max(INTERVIEW_LIMITS.invitesPerRequestMax) });
/** `reminded` and `delivered` count accepted, recorded reminders. `notDelivered` counts delivery failures. */
export const RemindResultSchema = z.strictObject({
  reminded: z.array(InvitationIdSchema),
  skipped: z.array(z.strictObject({ id: InvitationIdSchema, reason: z.enum(["limit", "too_soon", "not_open", "not_found", "no_channel", "delivery_failed", "in_flight"]) })),
  delivered: count,
  notDelivered: count,
});
export type RemindResult = z.infer<typeof RemindResultSchema>;

/** Who can still be reminded: open, under the cap, and 24 h since the last one. */
export function remindEligibility(row: Pick<InvitationRow, "status" | "remindCount" | "lastRemindedAt" | "invitedAt">, now: Date): "ok" | "limit" | "too_soon" | "not_open" {
  if (!(["invited", "in_progress", "abandoned"] as InvitationStatus[]).includes(row.status)) return "not_open";
  if (row.remindCount >= INTERVIEW_LIMITS.remindMaxPerPerson) return "limit";
  const last = Date.parse(row.lastRemindedAt ?? row.invitedAt);
  return now.getTime() - last < INTERVIEW_LIMITS.remindMinGapMs ? "too_soon" : "ok";
}

/** Home count links (#4210): one programme's invitations filtered by status and/or team. */
export const InvitationFilterSchema = z.strictObject({
  status: InvitationStatusSchema.optional(),
  team: z.string().trim().min(1).max(60).optional(),
});
export type InvitationFilter = z.infer<typeof InvitationFilterSchema>;
export const PROGRAMME_INVITATIONS_PAGE = 500;
export const ProgrammeInvitationRowSchema = InvitationRowSchema.extend({ interviewId: InterviewIdSchema, interviewTitle: z.string().max(INTERVIEW_LIMITS.titleMax) });
export const ProgrammeInvitationListSchema = z.strictObject({ items: z.array(ProgrammeInvitationRowSchema).max(PROGRAMME_INVITATIONS_PAGE), total: z.number().int().nonnegative() });
export type ProgrammeInvitationList = z.infer<typeof ProgrammeInvitationListSchema>;
