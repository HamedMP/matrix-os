import { z } from "zod/v4";
import { BrainNotePathSchema } from "./vault.js";

export const BRAIN_ASK_QUESTION_MAX = 2_000;
export const BRAIN_ASK_MAX_SNIPPETS = 8;
export const BRAIN_ASK_ITEM_ID_MAX_CHARS = 256;
export const BRAIN_ASK_TITLE_MAX_CHARS = 300;
export const BRAIN_ASK_SNIPPET_MAX_CHARS = 1_200;
export const BRAIN_ASK_PROMPT_MAX_CHARS = 12_000;
export const BRAIN_ASK_TIMEOUT_MS = 30_000;
export const BRAIN_ASK_RATE_PER_MINUTE = 20;

export const BrainAskScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }),
  /** "Ask about this note": the note and its 1-hop neighbours. */
  z.object({ kind: z.literal("note"), path: BrainNotePathSchema }),
]);

export const BrainAskRequestSchema = z.object({
  question: z.string().trim().min(1).max(BRAIN_ASK_QUESTION_MAX),
  scope: BrainAskScopeSchema.default({ kind: "all" }),
});
export type BrainAskRequest = z.input<typeof BrainAskRequestSchema>;

export const BrainAskSourceSchema = z.object({
  /** The number the answer cites as [n]. */
  n: z.number().int().positive(),
  itemId: z.string().min(1).max(BRAIN_ASK_ITEM_ID_MAX_CHARS),
  type: z.enum(["note", "app", "email", "calendar"]),
  title: z.string().min(1).max(BRAIN_ASK_TITLE_MAX_CHARS),
  path: BrainNotePathSchema.nullable(),
  /** For app rows: the app that holds it (opens on click) and its name. */
  appSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional(),
  appLabel: z.string().max(80).optional(),
  excerpt: z.string().max(BRAIN_ASK_SNIPPET_MAX_CHARS),
  occurredAt: z.iso.datetime(),
});
export type BrainAskSource = z.infer<typeof BrainAskSourceSchema>;

export const BrainAskStatusSchema = z.enum(["answered", "ungrounded", "no_sources", "no_route", "timed_out", "failed"]);
export type BrainAskStatus = z.infer<typeof BrainAskStatusSchema>;

const ASK_STATUS_COPY = {
  answered: null,
  no_sources: "Nothing in your brain matches.",
  ungrounded: "Couldn't ground an answer in your sources. Here are the closest matches.",
  no_route: "Answering needs an AI route. Add a model in Settings → Agents & providers; your matches are below.",
  timed_out: "Answer timed out",
  failed: "Couldn't answer right now",
} satisfies Record<BrainAskStatus, string | null>;

/** Ask and Research render their own actions alongside this message. */
export function brainAskStatusCopy<Status extends BrainAskStatus>(status: Status) {
  return ASK_STATUS_COPY[status];
}

export const BrainAskResultSchema = z.object({
  status: BrainAskStatusSchema,
  /** Present only when status is "answered": every [n] in it resolves to a source. */
  answer: z.string().max(8_000).nullable(),
  /** The numbers the answer cited, in order of first use. */
  cited: z.array(z.number().int().positive()).max(BRAIN_ASK_MAX_SNIPPETS),
  /** Everything retrieved, in prompt order; shown even when no answer was made. */
  sources: z.array(BrainAskSourceSchema).max(BRAIN_ASK_MAX_SNIPPETS),
  scope: z.object({
    searched: z.record(z.string(), z.number().int().nonnegative()),
    /** Google-origin snippets the chosen route may not receive (S-6). */
    droppedGoogle: z.number().int().nonnegative(),
  }),
  /** The route the snippets went to, by display name; null when no model was called. */
  route: z.object({ label: z.string().max(120) }).nullable(),
  durationMs: z.number().nonnegative(),
});
export type BrainAskResult = z.infer<typeof BrainAskResultSchema>;
