/**
 * FDE customer fleets (spec 2789 R-40..R-47, WS-11 Stack D). Layer D1: the
 * engagement between a forward-deployed engineer and a customer org, the
 * permission table, and the switcher's customer list.
 */
import { z } from "zod/v4";
import { CollaborationOrganizationIdSchema } from "#collaboration-identity";

export const FdeEngagementStateSchema = z.enum(["invited", "active", "readonly", "ended"]);

export const FdeEngagementSchema = z.object({
  organizationId: CollaborationOrganizationIdSchema,
  organizationName: z.string().min(1).max(200),
  state: FdeEngagementStateSchema,
  /** The FDE's own organization ("finna.ai"), shown as "Name (FDE, finna.ai)"; it owns the FDE's fleet templates. */
  homeOrganizationName: z.string().min(1).max(200).optional(),
  homeOrganizationId: CollaborationOrganizationIdSchema.optional(),
  computerCount: z.number().int().nonnegative(),
}).strict();

export const FdeCustomerListSchema = z.object({ customers: z.array(FdeEngagementSchema).max(100) }).strict();

/** What an FDE may do in a customer org (spec 2789 R-41, §9 "FDE limits"). */
export const FleetPermissionSchema = z.enum([
  "fleet.read",
  "fleet.provision",
  "fleet.rollout",
  "apps.install",
  "member.chats.read",
  "member.files.read",
  "member.brain.read",
  "billing.payer.decide",
  "billing.payer.request",
]);

export type FdeEngagement = z.infer<typeof FdeEngagementSchema>;
export type FdeEngagementState = z.infer<typeof FdeEngagementStateSchema>;
export type FleetPermission = z.infer<typeof FleetPermissionSchema>;

// ---------------------------------------------------------------------------
// D2 templates, D3 quote and batch (spec 2789 R-42..R-44; frames 23.3, 23.4)
// ---------------------------------------------------------------------------

export const FLEET_MIN_COMPUTERS = 3;
export const FLEET_MAX_COMPUTERS = 100;
export const FLEET_QUOTE_TTL_MS = 10 * 60_000;
export const FLEET_TEMPLATE_BODY_MAX_BYTES = 64 * 1024;

const Slug = z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/);

export const FleetTemplateBodySchema = z.object({
  apps: z.array(Slug).max(50),
  agents: z.array(z.enum(["claude", "codex", "opencode", "pi", "antigravity", "hermes"])).max(10),
  skills: z.array(Slug).max(50),
  integrations: z.array(Slug).max(30),
  policies: z.object({
    askBeforeCommands: z.boolean(),
    noExternalSharing: z.boolean(),
    /** Monthly AI budget per person in whole USD. */
    aiBudgetPerPersonUsd: z.number().int().min(0).max(10_000),
  }).strict(),
}).strict();

export const FleetTemplateSchema = z.object({
  templateId: z.uuid(),
  ownerOrganizationId: CollaborationOrganizationIdSchema,
  name: z.string().trim().min(1).max(80),
  body: FleetTemplateBodySchema,
  revision: z.number().int().positive(),
}).strict();

export const FleetTemplateListSchema = z.object({ templates: z.array(FleetTemplateSchema).max(100) }).strict();
export const CreateFleetTemplateInputSchema = z.object({ name: z.string().trim().min(1).max(80), body: FleetTemplateBodySchema }).strict();
export const UpdateFleetTemplateInputSchema = CreateFleetTemplateInputSchema.extend({ revision: z.number().int().positive() }).strict();

export const FleetPlanSchema = z.enum(["matrix_starter", "matrix_builder", "matrix_max"]);
export const FleetRegionSchema = z.enum(["region_fsn1", "region_nbg1", "region_hel1", "region_ash", "region_hil"]);

export const FleetAssigneeSchema = z.union([
  z.object({ actorId: z.string().regex(/^user_[A-Za-z0-9_-]{1,123}$/) }).strict(),
  z.object({ email: z.email().max(320) }).strict(),
]);

export const FleetQuoteInputSchema = z.object({
  templateId: z.uuid(),
  count: z.number().int().min(FLEET_MIN_COMPUTERS).max(FLEET_MAX_COMPUTERS),
  region: FleetRegionSchema,
  plan: FleetPlanSchema,
  assignees: z.array(FleetAssigneeSchema).max(FLEET_MAX_COMPUTERS).default([]),
}).strict();

export const FleetQuoteSchema = z.object({
  quoteId: z.uuid(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  expiresAt: z.iso.datetime(),
  count: z.number().int().min(FLEET_MIN_COMPUTERS).max(FLEET_MAX_COMPUTERS),
  plan: FleetPlanSchema,
  planLabel: z.string().min(1).max(80),
  region: FleetRegionSchema,
  regionLabel: z.string().min(1).max(80),
  lines: z.object({
    computeMonthlyUsd: z.number().nonnegative(),
    aiEstimateMonthlyUsd: z.number().nonnegative(),
    setupUsd: z.number().nonnegative(),
    totalMonthlyUsd: z.number().nonnegative(),
  }).strict(),
  /** Who pays until a payer change is approved (D5): the customer org by default. */
  payerLabel: z.string().min(1).max(200),
  etaMinutes: z.number().int().positive(),
}).strict();

export const CreateFleetBatchInputSchema = z.object({
  quoteId: z.uuid(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  idempotencyKey: z.uuid(),
}).strict();

export const FleetBatchStateSchema = z.enum(["queued", "running", "completed", "partial", "failed"]);

export const FleetBatchSchema = z.object({
  batchId: z.uuid(),
  state: FleetBatchStateSchema,
  total: z.number().int().positive(),
  created: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
  /** False until a provisioning worker is wired on this platform; the batch then waits, honestly. */
  provisioningAvailable: z.boolean(),
}).strict();

export type FleetTemplateBody = z.infer<typeof FleetTemplateBodySchema>;
export type FleetTemplate = z.infer<typeof FleetTemplateSchema>;
export type FleetQuoteInput = z.infer<typeof FleetQuoteInputSchema>;
export type FleetQuote = z.infer<typeof FleetQuoteSchema>;
export type FleetBatch = z.infer<typeof FleetBatchSchema>;

// ---------------------------------------------------------------------------
// D4 customer fleet view (spec 2789 R-45, frame 23.5)
// ---------------------------------------------------------------------------

export const FleetComputerStatusSchema = z.enum(["healthy", "updating", "offline", "waiting", "creating", "failed"]);

export const FleetComputerRowSchema = z.object({
  key: z.string().min(1).max(80),
  /** The computer handle once it exists. */
  computer: z.string().min(1).max(80).nullable(),
  /** Assigned person's name, or "Shared" for an unassigned computer. */
  person: z.string().min(1).max(200),
  status: FleetComputerStatusSchema,
  version: z.string().max(64).nullable(),
  /** Null until host metrics exist; rendered as "—". */
  cpuPercent: z.number().min(0).max(100).nullable(),
  aiThisMonthUsd: z.number().nonnegative().nullable(),
  lastSeenAt: z.iso.datetime().nullable(),
}).strict();

export const FleetViewSchema = z.object({
  summary: z.object({
    computers: z.number().int().nonnegative(),
    healthy: z.number().int().nonnegative(),
    offline: z.number().int().nonnegative(),
    waiting: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    /** The most common version among existing computers, with how many run it. */
    version: z.object({ current: z.string().max(64), onCurrent: z.number().int().nonnegative(), other: z.number().int().nonnegative() }).strict().nullable(),
    needsYou: z.number().int().nonnegative(),
  }).strict(),
  rows: z.array(FleetComputerRowSchema).max(100),
  nextCursor: z.string().min(1).max(256).optional(),
  observedAt: z.iso.datetime(),
}).strict();

export type FleetComputerRow = z.infer<typeof FleetComputerRowSchema>;
export type FleetView = z.infer<typeof FleetViewSchema>;

// ---------------------------------------------------------------------------
// D5: per-customer payer with customer-admin approval (spec 2789 R-46).

export const OrganizationPayerKindSchema = z.enum(["customer", "fde_org"]);

export const OrganizationPayerSchema = z.object({
  organizationId: CollaborationOrganizationIdSchema,
  /** Who pays now: "Customer pays" or "<FDE org> pays and re-bills". */
  payer: z.object({
    kind: OrganizationPayerKindSchema,
    payerOrganizationId: CollaborationOrganizationIdSchema.optional(),
    label: z.string().min(1).max(200),
  }).strict(),
  /** A change waiting on a customer admin who is not an FDE here; null once decided or after 7 days. */
  pending: z.object({
    kind: OrganizationPayerKindSchema,
    payerOrganizationId: CollaborationOrganizationIdSchema.optional(),
    label: z.string().min(1).max(200),
    requestedByName: z.string().min(1).max(200).optional(),
    expiresAt: z.iso.datetime(),
  }).strict().nullable(),
  canRequest: z.boolean(),
  canDecide: z.boolean(),
  /** False until WS-15 billing is wired: requests can wait, approval answers "unavailable". */
  billingAvailable: z.boolean(),
  revision: z.number().int().positive(),
}).strict();

export const PayerChangeInputSchema = z.object({ kind: OrganizationPayerKindSchema, revision: z.number().int().positive() }).strict();
export const PayerDecisionInputSchema = z.object({ decision: z.enum(["approve", "deny"]), revision: z.number().int().positive() }).strict();

export type OrganizationPayer = z.infer<typeof OrganizationPayerSchema>;
export type OrganizationPayerKind = z.infer<typeof OrganizationPayerKindSchema>;
export type PayerChangeInput = z.infer<typeof PayerChangeInputSchema>;
export type PayerDecisionInput = z.infer<typeof PayerDecisionInputSchema>;

// ---------------------------------------------------------------------------
// D6: handover and leave (spec 2789 R-47, frame 23.7).

/** Same shape as team-org's TeamActorIdSchema (a Clerk user id), kept local to avoid a module cycle. */
const HandoverActorIdSchema = z.string().regex(/^user_[A-Za-z0-9_-]{1,123}$/);

export const HandoverStepNameSchema = z.enum(["computers", "templates", "integrations", "engagement"]);

export const HandoverStepSchema = z.object({
  step: HandoverStepNameSchema,
  state: z.enum(["pending", "done", "failed"]),
  /** How many things moved; absent while pending. */
  count: z.number().int().nonnegative().optional(),
  /** Set when Matrix cannot move this kind of thing yet (never shown as success). */
  notTracked: z.literal(true).optional(),
}).strict();

export const HandoverSchema = z.object({
  handoverId: z.uuid(),
  state: z.enum(["prepared", "executing", "completed", "failed"]),
  toActorId: HandoverActorIdSchema,
  toName: z.string().min(1).max(200).optional(),
  keepReadonly: z.boolean(),
  readonlyUntil: z.iso.datetime().optional(),
  steps: z.array(HandoverStepSchema).length(4),
}).strict();

export const HandoverPreviewSchema = z.object({
  organizationName: z.string().min(1).max(200),
  /** Customer admins who are not FDEs here: the only people who can take over. */
  candidates: z.array(z.object({ actorId: HandoverActorIdSchema, name: z.string().min(1).max(200) }).strict()).max(200),
  computers: z.number().int().nonnegative(),
  templates: z.number().int().nonnegative(),
  /** Null when "Move billing to the customer first" or similar blocks the handover. */
  blockedReason: z.string().min(1).max(200).nullable(),
  latest: HandoverSchema.nullable(),
}).strict();

export const HandoverInputSchema = z.object({
  toActorId: HandoverActorIdSchema,
  keepReadonly: z.boolean(),
  /** The organization name, typed by the user (R-47); compared on the server too. */
  confirmName: z.string().min(1).max(200),
  idempotencyKey: z.uuid(),
}).strict();

export type Handover = z.infer<typeof HandoverSchema>;
export type HandoverInput = z.infer<typeof HandoverInputSchema>;
export type HandoverPreview = z.infer<typeof HandoverPreviewSchema>;
export type HandoverStepName = z.infer<typeof HandoverStepNameSchema>;

// ---------------------------------------------------------------------------
// D7: org billing account (spec 2789 R-46; WS-15-reviewed design requests/ws11-to-ws15-org-billing-design.md).

export const OrganizationBillingStateSchema = z.enum(["none", "setup_pending", "active", "past_due", "closing"]);

export const OrganizationBillingAccountSchema = z.object({
  organizationId: CollaborationOrganizationIdSchema,
  state: OrganizationBillingStateSchema,
  card: z.object({ brand: z.string().min(1).max(32), last4: z.string().regex(/^\d{4}$/) }).strict().optional(),
}).strict();

export const OrganizationBillingSetupResultSchema = z.object({ url: z.url().max(2048) }).strict();

export type OrganizationBillingAccount = z.infer<typeof OrganizationBillingAccountSchema>;
export type OrganizationBillingState = z.infer<typeof OrganizationBillingStateSchema>;
