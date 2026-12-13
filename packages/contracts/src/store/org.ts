import { z } from "zod/v4";
import { StoreListingIdSchema } from "./listing.js";

export const StoreOrgIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
export const StoreOrgPolicySchema = z.enum(["low_risk_instant", "admin_all", "anything"]);
export type StoreOrgPolicy = z.infer<typeof StoreOrgPolicySchema>;

/**
 * R-OR-3: a version is broad-access if it declares mail read or send, files outside its own app,
 * payments or finance, CRM writes or admin scopes. Pure over declared capabilities; computed on the
 * server for every decision.
 */
const BROAD_SERVICES = new Set(["gmail", "outlook", "mail", "google_drive", "dropbox", "onedrive", "box", "stripe", "quickbooks", "xero", "bokio", "plaid", "paypal"]);
const CRM_SERVICES = new Set(["hubspot", "salesforce", "pipedrive", "attio"]);
const ADMIN_ACTION = /(?:^|_)(?:admin|delete_user|manage_members|set_role)(?:_|$)/;

export function classifyStoreRisk(capabilities: readonly { id: string; actions: readonly string[] }[]): { risk: "low" | "broad"; reasons: string[] } {
  const reasons: string[] = [];
  for (const capability of capabilities) {
    if (capability.actions.length === 0) continue;
    if (BROAD_SERVICES.has(capability.id)) reasons.push(capability.id);
    else if (CRM_SERVICES.has(capability.id) && capability.actions.some(a => !/^(?:list|get|search|read)_/.test(a))) reasons.push(`${capability.id} writes`);
    else if (capability.actions.some(a => ADMIN_ACTION.test(a))) reasons.push(`${capability.id} admin`);
  }
  return { risk: reasons.length ? "broad" : "low", reasons };
}

/** The org install gate (R-OR-2): low-risk apps install instantly by default; broad ones need an approval. */
export function orgInstallDecision(policy: StoreOrgPolicy, risk: "low" | "broad", approved: boolean): "instant" | "approval_required" {
  if (approved || policy === "anything") return "instant";
  if (policy === "admin_all") return "approval_required";
  return risk === "low" ? "instant" : "approval_required";
}

/** Every `service.action` a release declares, sorted and without repeats: what an approval is bound to. */
export function storeScopeSet(capabilities: readonly { id: string; actions: readonly string[] }[]): string[] {
  return [...new Set(capabilities.flatMap(c => c.actions.map(a => `${c.id}.${a}`)))].sort();
}

/**
 * The gate's answer names the release it judged. An approval is bound to a reviewed release's
 * scopes (R-OR-3), so the computer checks that the answer is about the release it is about to
 * publish. The platform judges the live release only and always names it; it sends the decision
 * and its reasons, not the release's scope list (`scopes` is accepted for older answers and read
 * by nothing).
 *
 * `scopesDigest` is present only in the answer to a computer that named the scope set it is about
 * to grant (a bundled starter's, from its own catalog): the digest of the set the platform judged,
 * which it has compared with the computer's. A computer that asked with one accepts no answer
 * without it. Computers that do not ask with one never receive the field.
 */
/** SHA-256 over a release's whole scope set, as the platform computes it (hex). */
export const StoreScopeDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const StoreOrgGateAnswerSchema = z.strictObject({
  decision: z.enum(["instant", "approval_required"]),
  risk: z.enum(["low", "broad"]),
  reasons: z.array(z.string().max(80)).max(16),
  versionId: z.string().min(1).max(120).nullable(),
  scopes: z.array(z.string().max(130)).max(256).optional(),
  scopesDigest: StoreScopeDigestSchema.optional(),
});
export type StoreOrgGateAnswer = z.infer<typeof StoreOrgGateAnswerSchema>;
export const StoreVersionIdSchema = z.string().min(1).max(120);

/** The most scopes one release can declare: 8 services with 16 actions each (StoreWorksWithSchema). */
export const STORE_SCOPE_SET_MAX = 128;

/**
 * A member's request, for one release of a listing. `scopes` is that release's complete scope set
 * (never a prefix): an admin must be shown all of it before approving. `scopesDigest` identifies
 * exactly that set, and an approval echoes it with `versionId` (StoreOrgActionSchema `decide`).
 * `versionId` and `version` are null only on a request from before requests named a release; such
 * a request can be declined, not approved.
 */
export const StoreOrgRequestSchema = z.strictObject({
  id: z.uuid(),
  listingId: StoreListingIdSchema,
  listingName: z.string().max(40),
  requester: z.string().max(80),
  reason: z.string().max(280),
  versionId: StoreVersionIdSchema.nullable(),
  version: z.string().max(16).nullable(),
  scopes: z.array(z.string().max(130)).max(STORE_SCOPE_SET_MAX),
  scopesDigest: StoreScopeDigestSchema,
  /** The request's release is the listing's live one. False: a newer release is live, and approving this one does not cover it. */
  current: z.boolean(),
  status: z.enum(["pending", "approved", "declined", "expired"]),
  revision: z.number().int().min(1),
  createdAt: z.iso.datetime(),
});
export type StoreOrgRequest = z.infer<typeof StoreOrgRequestSchema>;

/**
 * The answer to a `request` action: the member's pending request for the listing's live release.
 * `created` is false when they had already asked for this release. `supersededRequestId` is their
 * earlier pending request for another release, which this one replaced (it is now `expired`).
 */
export const StoreOrgRequestResultSchema = z.strictObject({
  id: z.uuid(),
  created: z.boolean(),
  versionId: StoreVersionIdSchema,
  version: z.string().max(16),
  supersededRequestId: z.uuid().nullable(),
});
export type StoreOrgRequestResult = z.infer<typeof StoreOrgRequestResultSchema>;

/**
 * The answer to a `decide` action. `versionId` is the release the decision was about.
 * `coversLive` says whether the org's approval now lets the listing's live release in: false after
 * approving a request for an earlier release when the live one asks for more.
 */
export const StoreOrgDecisionResultSchema = z.strictObject({
  status: z.enum(["approved", "declined"]),
  versionId: StoreVersionIdSchema.nullable(),
  coversLive: z.boolean(),
});
export type StoreOrgDecisionResult = z.infer<typeof StoreOrgDecisionResultSchema>;

/**
 * What a computer knows when the org gate refuses a release (`approval_required` on install,
 * `org_approval_required` on update): the org, the listing and the exact release. With it the
 * member can ask for that release: `{ type: "request", listingId, versionId, reason }`.
 */
export const StoreOrgApprovalBlockSchema = z.strictObject({
  org: z.strictObject({ id: StoreOrgIdSchema, name: z.string().max(200) }),
  listingId: StoreListingIdSchema,
  versionId: StoreVersionIdSchema,
});
export type StoreOrgApprovalBlock = z.infer<typeof StoreOrgApprovalBlockSchema>;

/**
 * The block of an org refusal, as the gateway sends it (`{ error, block }`, status 423) and as a
 * client reads it: only with one of the two approval codes, and only when it is exactly the
 * schema's three fields. Anything else is no block (the code alone still stands).
 */
export function storeOrgApprovalBlock(code: unknown, block: unknown): StoreOrgApprovalBlock | undefined {
  if (code !== "approval_required" && code !== "org_approval_required") return undefined;
  return StoreOrgApprovalBlockSchema.safeParse(block).data;
}

export const StoreOrgStoreSchema = z.strictObject({
  org: z.strictObject({ id: StoreOrgIdSchema, name: z.string().max(200) }),
  role: z.enum(["admin", "member"]),
  memberCount: z.number().int().min(0),
  policy: StoreOrgPolicySchema,
  policyRevision: z.number().int().min(1),
  /** Admins only; members get their own pending requests. Paginated at 20. */
  queue: z.array(StoreOrgRequestSchema).max(20),
  approved: z.array(z.strictObject({ listingId: StoreListingIdSchema, name: z.string().max(40), enabled: z.boolean(), revision: z.number().int().min(1) })).max(100),
});
export type StoreOrgStore = z.infer<typeof StoreOrgStoreSchema>;

export const StoreOrgMembershipSchema = z.strictObject({ id: StoreOrgIdSchema, name: z.string().max(200), role: z.enum(["admin", "member"]) });

export const StoreOrgActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("set_policy"), baseRevision: z.number().int().min(1), policy: StoreOrgPolicySchema }),
  /**
   * Asks for the listing's live release. `versionId` names the release the member is blocked on
   * (an update from My apps); if that is no longer the live one the answer is `conflict`.
   */
  z.strictObject({ type: z.literal("request"), listingId: StoreListingIdSchema, reason: z.string().trim().max(280), versionId: StoreVersionIdSchema.optional() }),
  /**
   * An approval names what the admin was shown: the request's `versionId` and `scopesDigest`. The
   * platform refuses an approval without both (`invalid_request`) and one that does not match the
   * release's whole scope set (`conflict`). A decline needs neither.
   *
   * `too_large`: the org's approved scopes for this listing would pass their limit (512). Nothing
   * changed and the request is still pending. To approve it the admin first switches the listing's
   * approval off (`set_approval`, `enabled: false`), which drops the earlier releases' access.
   */
  z.strictObject({ type: z.literal("decide"), requestId: z.uuid(), baseRevision: z.number().int().min(1), decision: z.enum(["approved", "declined"]), versionId: StoreVersionIdSchema.optional(), scopesDigest: StoreScopeDigestSchema.optional() }),
  /**
   * Switches an approval the org already has (a row of `approved`) off or back on. It never gives
   * a first approval: a listing without one answers `conflict`. First approvals are `decide`.
   *
   * `baseRevision` is the `revision` of the row the admin was shown. Send it always. The platform
   * refuses to switch on without it (`invalid_request`) and answers `conflict` when the row has
   * changed since (another admin switched it): reload the list and let the admin decide again.
   * Optional only so a computer from before it was sent can still switch an approval off.
   */
  z.strictObject({ type: z.literal("set_approval"), listingId: StoreListingIdSchema, enabled: z.boolean(), baseRevision: z.number().int().min(1).optional() }),
]);
export type StoreOrgAction = z.infer<typeof StoreOrgActionSchema>;

export const STORE_ORG_PENDING_MAX = 200;
export const STORE_ORG_REQUEST_TTL_MS = 14 * 24 * 60 * 60 * 1000;
