/**
 * `matrix-factory` CLI routes on an employee gateway (`/api/factory/local/*`).
 * The agent in a factory tab calls them; the runner binds each call to the
 * tab's `factory_stage_run` label, so the body's stage run id must match it.
 */
import { z } from "zod/v4";
import { MessageIdSchema, StageRunIdSchema } from "./ids.js";
import { FACTORY_LIMITS, QuestionKindSchema, boundedText } from "./records.js";

export const FACTORY_LOCAL_API_BASE = "/api/factory/local";

/** `matrix-factory done`: the runner reads and validates `<stage folder>/result.json`. */
export const FactoryLocalDoneBodySchema = z.strictObject({
  stageRunId: StageRunIdSchema,
});
export const FactoryLocalDoneResponseSchema = z.strictObject({
  accepted: z.boolean(),
  /** Why the result was refused, for the agent to fix (fixed strings, never file content). */
  problems: z.array(z.string().max(300)).max(20),
});

/** `matrix-factory ask`: blocks the stage on a person's answer or approval. */
export const FactoryLocalAskBodySchema = z.strictObject({
  stageRunId: StageRunIdSchema,
  kind: QuestionKindSchema,
  prompt: boundedText(4096, 1),
  options: z.array(z.string().min(1).max(120)).max(8).default([]),
});

/** `matrix-factory reply`: an answer to people in the thread. */
export const FactoryLocalReplyBodySchema = z.strictObject({
  stageRunId: StageRunIdSchema,
  body: boundedText(FACTORY_LIMITS.messageBytes, 1),
  replyTo: MessageIdSchema.optional(),
});

/** `matrix-factory evidence`: a file in the stage folder to attach to the run (screenshot, log). */
export const FactoryLocalEvidenceBodySchema = z.strictObject({
  stageRunId: StageRunIdSchema,
  kind: z.enum(["screenshot", "log", "file"]),
  /** Relative to the stage folder; no `..`, no absolute paths. */
  path: z.string().min(1).max(200).regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/).refine((value) => !value.includes(".."), "Invalid path"),
  caption: z.string().max(300).optional(),
});

export const FactoryLocalOkResponseSchema = z.strictObject({ ok: z.literal(true) });

/** `result.json` for an implement (output `commits`) stage. */
export const CommitsResultSchema = z.strictObject({
  summary: boundedText(4000, 1),
  /** Conventional Commit parts for the PR title template. */
  type: z.string().regex(/^[a-z]+$/).max(16).optional(),
  scope: z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,40}$/).optional(),
  testsRun: z.array(z.string().max(300)).max(20).default([]),
  notes: z.string().max(4000).optional(),
});
export type CommitsResult = z.infer<typeof CommitsResultSchema>;

/** `result.json` for a review (output `findings`) stage; findings come from `.matrix/review-round-N.md`. */
export const FindingsResultSchema = z.strictObject({
  summary: boundedText(4000, 1),
  round: z.number().int().min(1).max(10),
  findings: z.array(z.strictObject({
    severity: z.enum(["blocking", "important", "nit"]),
    title: z.string().min(1).max(200),
    file: z.string().max(300).optional(),
    line: z.number().int().min(1).optional(),
    body: z.string().max(4000),
  })).max(100),
});
export type FindingsResult = z.infer<typeof FindingsResultSchema>;
