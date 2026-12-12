import { z } from "zod/v4";

export const BrainSettingsSchema = z.object({
  paused: z.boolean(),
  pausedAt: z.iso.datetime().nullable(),
  revision: z.number().int().positive(),
});
export type BrainSettings = z.infer<typeof BrainSettingsSchema>;

/** Optimistic: carries the revision the client saw; a stale one gets 409 with the current settings. */
export const BrainPauseRequestSchema = z.object({ baseRevision: z.number().int().positive() });

/**
 * Runtime facts the privacy page (C9) renders from, so no privacy line can claim something the
 * code does not do (S-5). `askRoute` is null when Ask has no route.
 */
export const BrainPrivacyFactsSchema = z.object({
  computerName: z.string().max(120),
  vaultPath: z.literal("~/brain"),
  /** Where the index lives: always the owner's own database on their computer. */
  indexLocation: z.literal("owner_database"),
  askRoute: z.object({ label: z.string().max(120), maxSnippets: z.number().int(), snippetChars: z.number().int() }).nullable(),
  /** Google-origin snippets may go to the Ask route (false until a google-data inference grant exists). */
  googleDataToAskRoute: z.boolean(),
  /** Onboarding analysis sends source content to a model: never in v1 (S-7). */
  onboardingSendsSourceContent: z.literal(false),
  paused: z.boolean(),
});
export type BrainPrivacyFacts = z.infer<typeof BrainPrivacyFactsSchema>;
