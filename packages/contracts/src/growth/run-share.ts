import { z } from "zod/v4";
import { HarnessIdSchema, RunRefSchema } from "#growth/milestones";
import { ShareLinkSchema } from "#team-org";

/**
 * Public run share pages (spec 2793 R-SHR-1..5; Figma 81.12 `3210:186937`).
 * A snapshot is built and scrubbed on the owner's computer, reviewed by the
 * owner, then stored on the platform (≤ 64 KiB) so viewing never wakes the
 * computer. Nothing is public until Publish.
 */
export const RUN_SHARE_MAX_STEPS = 20;
export const RUN_SHARE_MAX_STEP_CHARS = 280;
export const RUN_SHARE_MAX_BYTES = 64 * 1024;
export const RUN_SHARE_MAX_ACTIVE = 50;

/** `<slug>-<10 random base62>`: readable, and unguessable by its random part. */
export const RUN_SHARE_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?-[A-Za-z0-9]{10}$/;
export const RunShareIdSchema = z.string().regex(RUN_SHARE_ID_PATTERN);

const RunShareTitleSchema = z.string().min(1).max(120);
const RunShareLinkSchema = ShareLinkSchema.extend({
  kind: z.literal("run_page"),
  id: RunShareIdSchema,
  title: RunShareTitleSchema,
  access: z.literal("Anyone with the link"),
  expiresAt: z.null(),
  views: z.int().nonnegative(),
}).omit({ subtitle: true });

export const RunShareLinksSchema = z.strictObject({ links: z.array(RunShareLinkSchema).max(RUN_SHARE_MAX_ACTIVE) });
export type RunShareLinks = z.infer<typeof RunShareLinksSchema>;

export const REMOVAL_KINDS = ["path", "repository", "name", "email", "token", "host", "ip"] as const;
export const RemovalKindSchema = z.enum(REMOVAL_KINDS);
export type RemovalKind = z.infer<typeof RemovalKindSchema>;

export const REMOVAL_PLACEHOLDERS: Record<RemovalKind, string> = {
  path: "[file path removed]",
  repository: "[repository removed]",
  name: "[name removed]",
  email: "[email removed]",
  token: "[secret removed]",
  host: "[host removed]",
  ip: "[address removed]",
};

export const RemovalSummarySchema = z.strictObject(
  Object.fromEntries(REMOVAL_KINDS.map((kind) => [kind, z.number().int().min(0).max(100_000)])) as Record<RemovalKind, z.ZodNumber>,
);
export type RemovalSummary = z.infer<typeof RemovalSummarySchema>;

const StepSchema = z.string().min(1).max(RUN_SHARE_MAX_STEP_CHARS);

export const RunShareSnapshotSchema = z.strictObject({
  title: RunShareTitleSchema,
  harness: HarnessIdSchema,
  outcome: z.enum(["completed"]),
  durationSeconds: z.number().int().min(0).max(86_400 * 7),
  steps: z.array(StepSchema).min(1).max(RUN_SHARE_MAX_STEPS),
  tests: z.strictObject({ passed: z.number().int().min(0).max(1_000_000), failed: z.number().int().min(0).max(1_000_000) }).optional(),
  filesChanged: z.number().int().min(0).max(1_000_000).optional(),
  removals: RemovalSummarySchema,
});
export type RunShareSnapshot = z.infer<typeof RunShareSnapshotSchema>;

/** What the owner reviews: the scrubbed snapshot; nothing is published yet. */
export const RunSharePreviewSchema = z.strictObject({ runRef: RunRefSchema, snapshot: RunShareSnapshotSchema });
export type RunSharePreview = z.infer<typeof RunSharePreviewSchema>;
export const RunShareReviewSchema = RunSharePreviewSchema.extend({ reviewId: z.uuid() });
export type RunShareReview = z.infer<typeof RunShareReviewSchema>;

/** The owner may only remove steps; editing text is not offered (scrubbed text stays scrubbed). */
export const RunSharePublishRequestSchema = z.strictObject({
  removeSteps: z.array(z.number().int().min(0).max(RUN_SHARE_MAX_STEPS - 1)).max(RUN_SHARE_MAX_STEPS).default([]),
  showName: z.boolean(),
});
export type RunSharePublishRequest = z.infer<typeof RunSharePublishRequestSchema>;
export const RunShareReviewedPublishSchema = RunSharePublishRequestSchema.extend({ runRef: RunRefSchema, reviewId: z.uuid() });

/** Gateway → platform (runtime bearer, ≤ 80 KiB). */
export const RunShareStoreRequestSchema = z.strictObject({
  snapshot: RunShareSnapshotSchema,
  showName: z.boolean(),
});

export const RunSharePublishedSchema = z.strictObject({
  id: RunShareIdSchema,
  url: z.url().max(200),
});
export type RunSharePublished = z.infer<typeof RunSharePublishedSchema>;

export function summarizeRemovals(removals: RemovalSummary): string {
  const labels: Array<[RemovalKind, string, string]> = [
    ["path", "path", "paths"], ["repository", "repository", "repositories"], ["name", "name", "names"],
    ["email", "email", "emails"], ["token", "secret", "secrets"], ["host", "host", "hosts"], ["ip", "address", "addresses"],
  ];
  const parts = labels.filter(([kind]) => removals[kind] > 0)
    .map(([kind, one, many]) => `${removals[kind]} ${removals[kind] === 1 ? one : many}`);
  return parts.length ? parts.join(", ") : "Nothing private found";
}
