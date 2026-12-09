import { z } from "zod/v4";
import { ATTRIBUTION_K } from "./attribution.js";
import { InterviewIdSchema, SessionIdSchema } from "./ids.js";

export const SESSION_LIMITS = {
  segmentsMax: 2_000,
  segmentTextMax: 4_096,
  answerMax: 4_096,
  graceMinutes: 2,
  /** Unshared content of a session idle this long is deleted (R9/R39; B1 retention settings refine it). */
  unsharedIdleDays: 30,
} as const;

/** spec 2790 data model: `pending→consented→active⇄paused→ended→shared`, or declined/abandoned/failed/deleted. */
export const SESSION_STATES = ["pending", "consented", "active", "paused", "ended", "shared", "declined", "abandoned", "failed", "deleted"] as const;
export const SessionStateSchema = z.enum(SESSION_STATES);
export type SessionState = z.infer<typeof SessionStateSchema>;

/** The complete transition table. Anything not listed is refused. */
export const SESSION_TRANSITIONS: Readonly<Record<SessionState, readonly SessionState[]>> = {
  pending: ["consented", "declined"],
  consented: ["active", "abandoned", "deleted"],
  active: ["paused", "ended", "abandoned", "failed"],
  paused: ["active", "ended", "abandoned", "deleted"],
  ended: ["shared", "deleted"],
  abandoned: ["active", "deleted"],
  shared: [],
  declined: [],
  failed: ["deleted"],
  deleted: [],
};

export function canTransition(from: SessionState, to: SessionState): boolean {
  return SESSION_TRANSITIONS[from].includes(to);
}

/** States in which nothing about the session is readable by the programme. */
export function isPrivateToRespondent(state: SessionState): boolean {
  return state !== "shared";
}

export const SessionModeSchema = z.enum(["text", "voice"]);

export const SpeakerSchema = z.enum(["interviewer", "respondent"]);

export const TranscriptSegmentSchema = z.strictObject({
  seq: z.number().int().positive(),
  speaker: SpeakerSchema,
  text: z.string().max(SESSION_LIMITS.segmentTextMax),
  topicId: z.string().max(32).nullable(),
  edited: z.boolean(),
  at: z.iso.datetime(),
});
export type TranscriptSegment = z.infer<typeof TranscriptSegmentSchema>;

export const TopicProgressSchema = z.strictObject({
  id: z.string().max(32),
  title: z.string().max(120),
  required: z.boolean(),
  state: z.enum(["done", "current", "pending"]),
});

export const CONSENT_POLICY_VERSION = "2026-12-08";

/** The versioned consent card (R6). The hash of exactly this text goes to the consent record. */
export function consentCardText(input: { interviewer: string; maxMinutes: number; mode: "text" | "voice"; audioRetentionDays: number }): string {
  const recorded = input.mode === "voice" ? "your voice and a written transcript" : "a written transcript of your answers";
  return [
    `${input.interviewer} will ask how your work gets done, for about ${input.maxMinutes} minutes.`,
    `What is recorded: ${recorded}. Nothing about your feelings, mood or personality is assessed.`,
    input.mode === "voice" ? `Audio stays on the company computer for ${input.audioRetentionDays} days at most, and you can delete it.` : "No audio is recorded.",
    "Nothing is shared until you review the transcript and press Share. Your name stays hidden unless you choose to show it.",
    "You can stop at any time.",
  ].join("\n");
}

/** SHA-256 (hex) of the exact consent card text a person was shown. */
export const ConsentCardHashSchema = z.string().regex(/^[a-f0-9]{64}$/);

/** The card as shown: its text and the hash that an agreement must send back. */
export const ConsentCardSchema = z.strictObject({ policyVersion: z.string(), text: z.string().max(2_000), cardHash: ConsentCardHashSchema });
export type ConsentCard = z.infer<typeof ConsentCardSchema>;

/**
 * "I agree, start". `cardHash` is the hash of the card the person saw; if the card has changed
 * since, the start answers 409 `revision_conflict` with the current card and records nothing.
 */
export const StartSessionRequestSchema = z.strictObject({
  mode: z.literal("text"),
  consent: z.strictObject({ decision: z.literal("agreed"), policyVersion: z.literal(CONSENT_POLICY_VERSION), cardHash: ConsentCardHashSchema }),
});
export type StartSessionRequest = z.infer<typeof StartSessionRequestSchema>;

export const DeclineRequestSchema = z.strictObject({
  policyVersion: z.literal(CONSENT_POLICY_VERSION),
  cardHash: ConsentCardHashSchema,
  /** Follow-up choices ("remind me Friday", "talk to a person") are refused until they are delivered. */
  followUp: z.enum(["none"]).default("none"),
});

export const AnswerRequestSchema = z.strictObject({
  baseRevision: z.number().int().positive(),
  text: z.string().trim().min(1).max(SESSION_LIMITS.answerMax),
});

export const SessionControlRequestSchema = z.strictObject({ baseRevision: z.number().int().positive() });

export const EditSegmentRequestSchema = z.strictObject({
  baseRevision: z.number().int().positive(),
  text: z.string().trim().min(1).max(SESSION_LIMITS.segmentTextMax),
});

export const ShareRequestSchema = z.strictObject({
  baseRevision: z.number().int().positive(),
  showName: z.boolean(),
  keepAudio: z.boolean(),
});

/** Text hashed with the versioned share decision in the append-only consent log. */
export function shareConsentText({ showName, keepAudio }: { showName: boolean; keepAudio: boolean }): string {
  return `Share the reviewed transcript. Show my name: ${showName ? "yes" : "no"}. Keep audio: ${keepAudio ? "yes" : "no"}.`;
}

/** Typed confirmation for irreversible deletes (R10, R39): the word must be typed exactly. */
export const DELETE_CONFIRMATION = "DELETE";
export const DeleteSessionRequestSchema = z.strictObject({ confirm: z.literal(DELETE_CONFIRMATION) });

/** What the respondent sees of their own session. Never served to the organiser. */
export const RespondentSessionSchema = z.strictObject({
  id: SessionIdSchema,
  interviewId: InterviewIdSchema,
  interviewTitle: z.string().max(120),
  interviewer: z.string().max(40),
  state: SessionStateSchema,
  mode: SessionModeSchema,
  revision: z.number().int().positive(),
  topics: z.array(TopicProgressSchema).max(12),
  segments: z.array(TranscriptSegmentSchema).max(SESSION_LIMITS.segmentsMax),
  maxMinutes: z.number().int().positive(),
  startedAt: z.iso.datetime().nullable(),
  endedAt: z.iso.datetime().nullable(),
  /**
   * The label this person's hidden-name transcript carries. Until it is released this is the
   * guaranteed fallback ("a participant"), so it never changes with other people's shares.
   */
  hiddenNameLabel: z.string().max(160),
  displayName: z.string().max(120),
});
export type RespondentSession = z.infer<typeof RespondentSessionSchema>;

/** The member's own entry point for an interview inside Matrix (R5). */
export const MyInterviewSchema = z.strictObject({
  interviewId: InterviewIdSchema,
  invited: z.boolean(),
  session: RespondentSessionSchema.nullable(),
  declined: z.boolean(),
  consentCard: ConsentCardSchema,
});
export type MyInterview = z.infer<typeof MyInterviewSchema>;

/**
 * Shared transcripts as the programme sees them. A named transcript is readable from its own
 * Share. A hidden-name transcript is readable only inside a cohort of at least ATTRIBUTION_K
 * hidden-name responses from people who do not administer the programme.
 * The timestamp is reduced to the day the evidence became visible.
 * Anonymous transcripts in a cohort share that day and segments carry no per-line times.
 */
export const SharedTranscriptSchema = z.strictObject({
  sessionId: SessionIdSchema,
  attribution: z.string().max(160),
  sharedOn: z.iso.date(),
  segments: z.array(TranscriptSegmentSchema.omit({ edited: true, at: true })).max(SESSION_LIMITS.segmentsMax),
});
/** Shared transcripts in session ID order, 100 per page. */
export const SHARED_TRANSCRIPTS_PAGE = 100;
export const TranscriptCursorSchema = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
export const SharedTranscriptListSchema = z.strictObject({
  items: z.array(SharedTranscriptSchema).max(SHARED_TRANSCRIPTS_PAGE),
  nextCursor: TranscriptCursorSchema.nullable(),
  /**
   * What the programme may know about responses it cannot read one by one: how many people
   * completed (named completions, plus hidden-name ones counted in groups of at least
   * ATTRIBUTION_K), and the cohort size a hidden-name transcript needs.
   * The number of shares still withheld is deliberately absent.
   */
  aggregate: z.strictObject({ completed: z.number().int().nonnegative(), minimumGroup: z.literal(ATTRIBUTION_K) }),
});
export type SharedTranscript = z.infer<typeof SharedTranscriptSchema>;
export type SharedTranscriptList = z.infer<typeof SharedTranscriptListSchema>;
