import { z } from "zod/v4";
import { TerminalCallerInputSchema } from "#agents-orchestration/approvals";
import { ClientRequestIdSchema } from "#agents-orchestration/inbox";
import { NodeIdSchema } from "#agents-orchestration/spawn";

/**
 * Spec 2782 BRD-2: diff and markdown comments collected into a batch and sent to agents.
 * An agent marks a comment addressed with the commit that fixed it, from its own pane.
 */
export const REVIEW_BATCH_MAX_COMMENTS = 100;

/** Repo-relative: no absolute paths, no parent segments, no NUL. */
const RepoPathSchema = z.string().min(1).max(1_024)
  .refine((path) => !path.startsWith("/") && !path.includes("\0") && !path.split(/[\\/]/).includes(".."), "repo-relative path");

export const ReviewCommentInputSchema = z.object({
  kind: z.enum(["diff", "markdown"]),
  path: RepoPathSchema,
  line: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
  body: z.string().trim().min(1).max(2_000),
}).strict().refine((comment) => comment.endLine === undefined || (comment.line !== undefined && comment.endLine >= comment.line), "endLine after line");
export type ReviewCommentInput = z.infer<typeof ReviewCommentInputSchema>;

export const CreateReviewBatchRequestSchema = z.object({
  title: z.string().trim().min(1).max(120),
  clientRequestId: ClientRequestIdSchema,
}).strict();
export const AddReviewCommentsRequestSchema = z.object({ comments: z.array(ReviewCommentInputSchema).min(1).max(REVIEW_BATCH_MAX_COMMENTS) }).strict();
export const SendReviewBatchRequestSchema = z.object({
  nodeIds: z.array(NodeIdSchema).min(1).max(20).refine((ids) => new Set(ids).size === ids.length, "duplicate agents"),
}).strict();
export const MarkAddressedRequestSchema = z.object({
  caller: TerminalCallerInputSchema,
  commit: z.string().regex(/^[0-9a-f]{7,40}$/),
}).strict();

export const ReviewCommentSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(["diff", "markdown"]),
  path: z.string().max(1_024),
  line: z.number().int().nullable(),
  endLine: z.number().int().nullable(),
  body: z.string().max(2_000),
  addressedBy: z.object({ nodeId: NodeIdSchema, name: z.string().max(64) }).strict().nullable(),
  addressedCommit: z.string().max(40).nullable(),
  addressedAt: z.string().datetime().nullable(),
}).strict();
export type ReviewComment = z.infer<typeof ReviewCommentSchema>;

export const ReviewBatchSchema = z.object({
  id: z.string().uuid(),
  title: z.string().max(120),
  state: z.enum(["draft", "sent"]),
  comments: z.array(ReviewCommentSchema).max(REVIEW_BATCH_MAX_COMMENTS),
  recipients: z.array(z.object({ nodeId: NodeIdSchema, name: z.string().max(64), state: z.enum(["delivered", "failed"]) }).strict()).max(20),
  counts: z.object({ total: z.number().int().min(0), addressed: z.number().int().min(0) }).strict(),
  revision: z.number().int().min(1),
}).strict();
export type ReviewBatch = z.infer<typeof ReviewBatchSchema>;
export const ReviewBatchResponseSchema = z.object({ batch: ReviewBatchSchema }).strict();
