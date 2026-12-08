import { z } from "zod/v4";
import { BrainSourcesProgressSchema } from "./sources.js";

/** Her onboarding stages, in order (Figma C1 … C8). */
export const BRAIN_ONBOARDING_STAGES = ["hello", "life", "sources", "analysing", "learned", "suggestions", "hatch", "done"] as const;
export const BrainOnboardingStageSchema = z.enum(BRAIN_ONBOARDING_STAGES);
export type BrainOnboardingStage = z.infer<typeof BrainOnboardingStageSchema>;

/**
 * The moves the stage endpoint makes: each stage, and the stages it can be reached from. Forward
 * along hello → life → (sources → analysing) → learned, plus the Back moves. Two moves are not
 * here because they have their own endpoints: learned → suggestions happens only through
 * "Looks right", and done only through complete, from `BRAIN_ONBOARDING_COMPLETE_FROM`.
 */
export const BRAIN_ONBOARDING_MOVES_INTO: Readonly<Record<Exclude<BrainOnboardingStage, "done">, readonly BrainOnboardingStage[]>> = {
  hello: [],
  life: ["hello", "sources", "learned"],
  sources: ["life", "analysing"],
  analysing: ["sources"],
  learned: ["life", "sources", "analysing", "suggestions"],
  suggestions: ["hatch"],
  hatch: ["suggestions"],
};
export const BRAIN_ONBOARDING_COMPLETE_FROM: readonly BrainOnboardingStage[] = ["suggestions", "hatch"];

export const BRAIN_ONBOARDING_TURN_MAX_BYTES = 4 * 1024;
export const BRAIN_NOTED_MAX = 50;

const encoder = new TextEncoder();

export const BrainNotedKindSchema = z.enum(["person", "place", "work", "pet", "interest", "routine", "date"]);
export type BrainNotedKind = z.infer<typeof BrainNotedKindSchema>;

/** One "Noted" chip: something Matrix heard, which the person can correct or remove. */
export const BrainNotedChipSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  kind: BrainNotedKindSchema,
  label: z.string().trim().min(1).max(80),
  /** e.g. "partner", "daughter", "Lisbon" context. */
  detail: z.string().max(80).nullable(),
});
export type BrainNotedChip = z.infer<typeof BrainNotedChipSchema>;

export const BrainOnboardingTurnSchema = z.object({
  role: z.enum(["matrix", "person"]),
  text: z.string().max(BRAIN_ONBOARDING_TURN_MAX_BYTES),
  at: z.iso.datetime(),
});

export const BrainOnboardingStateSchema = z.object({
  id: z.string().uuid(),
  stage: BrainOnboardingStageSchema,
  revision: z.number().int().positive(),
  noted: z.array(BrainNotedChipSchema).max(BRAIN_NOTED_MAX),
  transcript: z.array(BrainOnboardingTurnSchema).max(40),
  /** How Noted chips were made: on-computer rules, or the named model route (C9 renders this). */
  notedBy: z.object({ kind: z.enum(["local_rules", "model"]), label: z.string().max(120) }),
  startedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});
export type BrainOnboardingState = z.infer<typeof BrainOnboardingStateSchema>;
export const BrainOnboardingStateResponseSchema = z.object({
  session: BrainOnboardingStateSchema.nullable(),
  progress: BrainSourcesProgressSchema.optional(),
});

/** Typed or transcribed utterance text only: never source content (O-2). */
/** Every write names the session it was based on, so a stale tab can never change a newer session. */
const SessionRef = { sessionId: z.string().uuid(), baseRevision: z.number().int().positive() };

export const BrainOnboardingAnswerSchema = z.object({
  ...SessionRef,
  text: z.string().trim().min(1).refine((value) => encoder.encode(value).byteLength <= BRAIN_ONBOARDING_TURN_MAX_BYTES, "turn too large"),
});

export const BrainOnboardingNotedUpdateSchema = z.object({
  ...SessionRef,
  noted: z.array(BrainNotedChipSchema).max(BRAIN_NOTED_MAX),
});

export const BrainOnboardingAdvanceSchema = z.object({
  ...SessionRef,
  stage: BrainOnboardingStageSchema,
});

export const BrainOnboardingCompleteSchema = z.object(SessionRef);

export const BRAIN_ONBOARDING_REVIEWED_MAX = 2_000;
/**
 * C5 "Looks right": the candidates the owner saw, each at the revision shown. Only these are
 * confirmed; a candidate added or changed since stays a candidate. An absent list confirms nothing.
 */
export const BrainOnboardingLearnedConfirmSchema = z.object({
  ...SessionRef,
  reviewed: z.array(z.object({ id: z.string().uuid(), revision: z.number().int().positive() })).max(BRAIN_ONBOARDING_REVIEWED_MAX).default([]),
});
export type BrainOnboardingLearnedConfirm = z.infer<typeof BrainOnboardingLearnedConfirmSchema>;

/** Personal apps Her onboarding can suggest (slugs per spec A-8). Rabbits and routines arrive with WS-6. */
export const BRAIN_SUGGESTABLE_APPS = ["brain-people", "brain-subscriptions", "events", "birthdays", "chores"] as const;
export const BrainSuggestableAppSchema = z.enum(BRAIN_SUGGESTABLE_APPS);

export const BrainSuggestionSchema = z.object({
  id: z.string().uuid(),
  kind: z.literal("app"),
  app: BrainSuggestableAppSchema,
  title: z.string().max(80),
  /** One line on why, from what was Noted. */
  why: z.string().max(160),
  status: z.enum(["pending", "accepted", "declined"]),
  revision: z.number().int().positive(),
  /** While set and in the future, the last decision can be undone. */
  undoUntil: z.iso.datetime().nullable(),
});
export type BrainSuggestion = z.infer<typeof BrainSuggestionSchema>;

export const BrainSuggestionsResponseSchema = z.object({
  suggestions: z.array(BrainSuggestionSchema).max(20),
  /** Decisions persisted in the database, never taps (C6 counter). */
  counts: z.object({ accepted: z.number().int().nonnegative(), declined: z.number().int().nonnegative(), pending: z.number().int().nonnegative() }),
});
export type BrainSuggestionsResponse = z.infer<typeof BrainSuggestionsResponseSchema>;

export const BrainSuggestionDecisionSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("accept"), baseRevision: z.number().int().positive() }),
  z.object({ decision: z.literal("not_now"), baseRevision: z.number().int().positive() }),
  z.object({ decision: z.literal("undo"), baseRevision: z.number().int().positive() }),
]);

/** C8: only what was actually set up, read from the database. */
export const BrainOnboardingSummarySchema = z.object({
  apps: z.array(z.object({ app: BrainSuggestableAppSchema, title: z.string(), path: z.string() })).max(20),
  notes: z.number().int().nonnegative(),
  noted: z.number().int().nonnegative(),
  /** Person notes in People/ after onboarding wrote one per Noted person. */
  people: z.number().int().nonnegative(),
});
export type BrainOnboardingSummary = z.infer<typeof BrainOnboardingSummarySchema>;
