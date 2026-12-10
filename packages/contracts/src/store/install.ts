import { z } from "zod/v4";
import { StoreListingIdSchema, StoreServiceIdSchema, StoreSlugSchema, StoreWorksWithSchema } from "./listing.js";
import { StoreInstallSourceSchema } from "./analytics.js";

/** Install job states (spec 2786 linearizability): one writer, the job runner, moves them forward. */
export const STORE_INSTALL_STATES = ["planned", "downloading", "verifying", "staging", "tables", "grants", "publishing", "installed", "failed"] as const;
export const StoreInstallStateSchema = z.enum(STORE_INSTALL_STATES);
export type StoreInstallState = z.infer<typeof StoreInstallStateSchema>;

export const STORE_INSTALL_TERMINAL: readonly StoreInstallState[] = ["installed", "failed"];

/** The five user-visible progress lines (R-IN-8), in order. */
export const STORE_INSTALL_STEPS = ["downloaded", "verified", "tables", "linking", "desktop"] as const;
export type StoreInstallStep = (typeof STORE_INSTALL_STEPS)[number];

/**
 * "conflict": the app's name is taken on this computer (an app folder, or another app's kept data).
 * "paused": installs were switched off before this one ran (the platform refused its download or
 * its org check as paused, or a saved install met the switch off at start). Nothing is wrong with
 * the app or the computer and nothing was installed; a retry works once installs are back on.
 */
export const StoreInstallFailureCodeSchema = z.enum(["download_failed", "verify_failed", "tables_failed", "grants_failed", "publish_failed", "busy", "stalled", "unavailable", "changed", "conflict", "paused"]);
export type StoreInstallFailureCode = z.infer<typeof StoreInstallFailureCodeSchema>;

export const StoreInstallPlanRequestSchema = z.strictObject({ listingId: StoreListingIdSchema });

export const StoreInstallPlanSchema = z.strictObject({
  planId: z.uuid(),
  planRevision: z.number().int().min(1),
  listingId: StoreListingIdSchema,
  slug: StoreSlugSchema,
  name: z.string().min(1).max(40),
  version: z.string().max(16),
  computer: z.strictObject({ name: z.string().min(1).max(80), version: z.string().max(40) }),
  integrations: z.array(StoreWorksWithSchema).max(8),
  /** R-IN-5: what the app may do, from declared capabilities only. Empty means "only its own tables". */
  permissions: z.array(z.strictObject({ service: StoreServiceIdSchema, serviceName: z.string().max(60), actions: z.array(z.string().max(64)).max(16) })).max(8),
  firstParty: z.boolean(),
  alreadyInstalled: z.boolean(),
  /**
   * R-OR-5: the org gate for this member, or null outside an org.
   *
   * `versionId` is the release the gate judged, present only when the decision is
   * `approval_required` (and the platform named a release). A request made from this plan names it
   * (`{ type: "request", listingId, versionId, reason }`), so the admin is asked about the release
   * this plan describes. If a newer release is live by then the platform answers `conflict`: make a
   * new plan and show it before asking again.
   */
  org: z.strictObject({ id: z.string().max(128), name: z.string().max(200), decision: z.enum(["instant", "approval_required"]), reasons: z.array(z.string().max(80)).max(16), versionId: z.string().min(1).max(120).optional() }).nullable(),
  /**
   * Set when the org's membership or approval rules could not be read. `org` is then null, which
   * does not mean "outside an org": this plan cannot be started, and the dialog offers a retry.
   */
  orgPolicy: z.literal("unavailable").optional(),
  /** R-ER-4: null when compatible. */
  incompatible: z.strictObject({ minVersion: z.string().max(40), currentVersion: z.string().max(40) }).nullable(),
  expiresAt: z.iso.datetime(),
});
export type StoreInstallPlan = z.infer<typeof StoreInstallPlanSchema>;

// Where in the Store the owner found the app (R-PS-3): StoreInstallSourceSchema, defined with the analytics it feeds.

export const StoreInstallStartSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("start"),
    planId: z.uuid(),
    planRevision: z.number().int().min(1),
    skipped: z.array(StoreServiceIdSchema).max(8),
    shareWithOrg: z.boolean().default(false),
    /** The Store entry point the install was started from. Left out: reported as `other`. */
    source: StoreInstallSourceSchema.optional(),
  }),
]);
export type StoreInstallStart = z.infer<typeof StoreInstallStartSchema>;

export const StoreInstallJobSchema = z.strictObject({
  id: z.uuid(),
  listingId: StoreListingIdSchema,
  name: z.string().max(40),
  version: z.string().max(16),
  /** Bundled "Made by Matrix" installs copy from the OS; community installs download and verify. */
  firstParty: z.boolean(),
  state: StoreInstallStateSchema,
  /** Completed progress lines, 0..5. */
  stepsDone: z.number().int().min(0).max(5),
  errorCode: StoreInstallFailureCodeSchema.nullable(),
  /** Index of the failed progress line (R-ER-2), null unless failed. */
  failedStep: z.number().int().min(0).max(4).nullable(),
  launchPath: z.string().max(512).nullable(),
  /** Skipped required integrations: the app runs in limited mode until they connect (R-IN-4). */
  limitedBy: z.array(StoreServiceIdSchema).max(8),
  revision: z.number().int().min(1),
  updatedAt: z.iso.datetime(),
});
export type StoreInstallJob = z.infer<typeof StoreInstallJobSchema>;

/** R-ER-3: the only reasons an integration sign-in failure may show. */
export const STORE_CONNECT_FAILURE_COPY = {
  cancelled: "You closed the sign-in window.",
  timeout: "Sign-in took too long.",
  admin_approval: "Your workspace needs an admin to approve Matrix.",
  unavailable: "This integration isn't available right now.",
  unknown: "Something went wrong while signing in.",
} as const;
export type StoreConnectFailure = keyof typeof STORE_CONNECT_FAILURE_COPY;
