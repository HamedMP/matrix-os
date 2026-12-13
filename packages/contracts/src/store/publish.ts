import { z } from "zod/v4";
import { StoreCategoryIdSchema, StoreServiceIdSchema, StoreSlugSchema } from "./listing.js";
import { StoreScrubFindingSchema, StoreFindingKindSchema } from "./scrub.js";

export const StoreDraftIdSchema = z.uuid();

/** R-PB-1: an owner-built app that can (or cannot yet) be published. */
export const StorePublishableAppSchema = z.strictObject({
  slug: StoreSlugSchema,
  name: z.string().min(1).max(80),
  runtime: z.string().max(16),
  /** null when publishable; otherwise the fixed reason (R-PB-7). `reserved_name`: isReservedStoreSlug. */
  blockedReason: z.enum(["needs_server", "no_build", "reserved_name"]).nullable(),
  tables: z.number().int().min(0).max(64),
  updatedAt: z.iso.datetime().nullable(),
  draftId: StoreDraftIdSchema.nullable(),
});
export type StorePublishableApp = z.infer<typeof StorePublishableAppSchema>;

export const StorePublishIntegrationSchema = z.strictObject({
  service: StoreServiceIdSchema,
  actions: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)).max(16),
  required: z.boolean(),
  /** R-PB-4: mandatory for optional integrations, at most 120 characters. */
  withoutIt: z.string().trim().max(120),
});

export const StoreListingDetailsSchema = z.strictObject({
  name: z.string().trim().min(1).max(40),
  category: StoreCategoryIdSchema,
  tagline: z.string().trim().min(1).max(80),
  about: z.string().trim().max(2000),
  integrations: z.array(StorePublishIntegrationSchema).max(8),
}).superRefine((value, ctx) => {
  for (const [i, integration] of value.integrations.entries()) {
    if (!integration.required && integration.withoutIt.length === 0) ctx.addIssue({ code: "custom", path: ["integrations", i, "withoutIt"], message: "Say what stops working without it" });
  }
});
export type StoreListingDetails = z.infer<typeof StoreListingDetailsSchema>;

export const STORE_SCRUB_ROWS = ["clean_copy", "personal", "secret", "sample", "private_file", "credential"] as const;
export const StoreScrubRowStateSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("pending") }),
  z.strictObject({ status: z.literal("running") }),
  z.strictObject({ status: z.literal("done"), found: z.number().int().min(0) }),
  /** Never a pass: a step that could not run says why. */
  z.strictObject({ status: z.literal("skipped"), reason: z.enum(["ai_unavailable", "no_tables"]) }),
]);

export const StoreScrubStatusSchema = z.strictObject({
  status: z.enum(["idle", "running", "done", "paused", "failed"]),
  filesTotal: z.number().int().min(0),
  filesChecked: z.number().int().min(0),
  chunk: z.number().int().min(0),
  chunks: z.number().int().min(0),
  currentDir: z.string().max(256).nullable(),
  /** The Matrix AI personal-data pass (R-SC-3). "unavailable" is shown as such, never as a pass. */
  ai: z.enum(["unavailable", "done", "paused"]),
  rows: z.strictObject(Object.fromEntries(STORE_SCRUB_ROWS.map(row => [row, StoreScrubRowStateSchema])) as Record<(typeof STORE_SCRUB_ROWS)[number], typeof StoreScrubRowStateSchema>),
});
export type StoreScrubStatus = z.infer<typeof StoreScrubStatusSchema>;

export const StorePublishDraftSchema = z.strictObject({
  id: StoreDraftIdSchema,
  appSlug: StoreSlugSchema,
  revision: z.number().int().min(1),
  step: z.enum(["details", "integrations", "privacy", "review", "visibility", "ready", "submitted"]),
  listing: StoreListingDetailsSchema,
  analysis: z.strictObject({ ok: z.boolean(), filesAnalyzed: z.number().int().min(0), notes: z.array(z.string().max(300)).max(20) }),
  scrub: StoreScrubStatusSchema,
  findings: z.array(StoreScrubFindingSchema).max(1000),
  /** Findings beyond the first 1000 (already decided ones are listed last, so these need nothing). */
  findingsHidden: z.number().int().min(0).optional(),
  seenGroups: z.array(StoreFindingKindSchema).max(5),
  excludedFiles: z.array(z.string().max(512)).max(2000),
  visibility: z.enum(["public", "org", "link"]),
  autoUpdate: z.boolean(),
  /** The submit guard (model invariant NoUnresolvedFindingPublished). */
  /** Set once the platform accepted the submission. */
  submission: z.strictObject({ listingId: z.string().max(96), versionId: z.string().max(120), version: z.string().max(16), submittedAt: z.iso.datetime() }).nullable(),
  canSubmit: z.strictObject({ ok: z.boolean(), reason: z.enum(["ok", "scrub_incomplete", "unresolved", "blocked", "unseen_groups"]) }),
  updatedAt: z.iso.datetime(),
});
export type StorePublishDraft = z.infer<typeof StorePublishDraftSchema>;

export const StoreDraftPatchSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("details"), baseRevision: z.number().int().min(1), listing: StoreListingDetailsSchema }),
  z.strictObject({ type: z.literal("visibility"), baseRevision: z.number().int().min(1), visibility: z.enum(["public", "org", "link"]), autoUpdate: z.boolean() }),
  z.strictObject({ type: z.literal("decide"), baseRevision: z.number().int().min(1), findingId: z.string().regex(/^[a-f0-9]{24}$/), decision: z.enum(["removed", "kept"]) }),
  z.strictObject({ type: z.literal("seen"), baseRevision: z.number().int().min(1), group: StoreFindingKindSchema }),
  z.strictObject({ type: z.literal("leave_out"), baseRevision: z.number().int().min(1), file: z.string().min(1).max(512) }),
]);
export type StoreDraftPatch = z.infer<typeof StoreDraftPatchSchema>;
