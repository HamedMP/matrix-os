import { z } from "zod/v4";

/**
 * Spec 2731 (ENG-623): shared contract for the fleet admin API under
 * `/api/admin/fleet`. The platform, the shell bridges and the fleet admin app
 * all validate against these schemas. Permissions are derived from a role and
 * never stored.
 */

export const FLEET_ADMIN_BASE_PATH = "/api/admin/fleet";
export const FLEET_ADMIN_CAPABILITY = "fleet_admin.v1";
export const FLEET_ADMIN_APP_CONTEXT_HEADER = "x-matrix-app-context";
export const FLEET_ADMIN_REQUEST_HEADER = "x-matrix-admin";
/** Mutating admin requests carry at most this many body bytes. */
export const FLEET_ADMIN_BODY_LIMIT_BYTES = 4096;

export const FleetRoleSchema = z.enum(["viewer", "operator", "billing", "owner"]);
export type FleetRole = z.infer<typeof FleetRoleSchema>;

export const FleetPermissionSchema = z.enum([
  "fleet:read",
  "fleet:pii",
  "fleet:lifecycle",
  "fleet:billing",
  "fleet:audit_all",
  "fleet:grants",
  "fleet:destroy",
]);
export type FleetPermission = z.infer<typeof FleetPermissionSchema>;

const ROLE_ORDER: readonly FleetRole[] = ["viewer", "operator", "billing", "owner"];
const ROLE_ADDS: Readonly<Record<FleetRole, readonly FleetPermission[]>> = Object.freeze({
  viewer: ["fleet:read"],
  operator: ["fleet:pii", "fleet:lifecycle"],
  billing: ["fleet:billing"],
  owner: ["fleet:audit_all", "fleet:grants", "fleet:destroy"],
});

/** Roles are hierarchical: each role holds its own permissions and those of every lower role. */
export function fleetPermissions(role: FleetRole): FleetPermission[] {
  const rank = ROLE_ORDER.indexOf(role);
  return ROLE_ORDER.slice(0, rank + 1).flatMap((r) => ROLE_ADDS[r]);
}

export function fleetRoleAtLeast(role: FleetRole, minimum: FleetRole): boolean {
  return ROLE_ORDER.indexOf(role) >= ROLE_ORDER.indexOf(minimum);
}

export const ClerkUserIdSchema = z.string().regex(/^user_[A-Za-z0-9]{1,128}$/);
export const FleetMachineIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const FleetAppIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const FleetBuildIdSchema = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * Which app UI a staff request comes from. The viewer's shell sets this header;
 * the platform verifies it against the viewer's launch or approved build.
 * Format: `shared;<scopeId>;<launchId>`, `owner;<appId>;<buildId>` or `platform_page`.
 */
export const FleetAppContextSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("shared"), scopeId: z.uuid(), launchId: z.uuid() }),
  z.strictObject({ kind: z.literal("owner"), appId: FleetAppIdSchema, buildId: FleetBuildIdSchema }),
  z.strictObject({ kind: z.literal("platform_page") }),
]);
export type FleetAppContext = z.infer<typeof FleetAppContextSchema>;

const MAX_APP_CONTEXT_HEADER = 256;

export function parseFleetAppContextHeader(value: string | undefined | null): FleetAppContext | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_APP_CONTEXT_HEADER) return null;
  const parts = value.split(";");
  let candidate: unknown;
  if (parts[0] === "shared" && parts.length === 3) candidate = { kind: "shared", scopeId: parts[1], launchId: parts[2] };
  else if (parts[0] === "owner" && parts.length === 3) candidate = { kind: "owner", appId: parts[1], buildId: parts[2] };
  else if (parts[0] === "platform_page" && parts.length === 1) candidate = { kind: "platform_page" };
  else return null;
  const parsed = FleetAppContextSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export function formatFleetAppContextHeader(context: FleetAppContext): string {
  if (context.kind === "shared") return `shared;${context.scopeId};${context.launchId}`;
  if (context.kind === "owner") return `owner;${context.appId};${context.buildId}`;
  return "platform_page";
}

export const FleetAdminErrorCodeSchema = z.enum([
  "unauthorized",
  "not_staff",
  "forbidden",
  "invalid_request",
  "not_found",
  "conflict",
  "billing_suspended",
  "step_up_required",
  "expired",
  "limit",
  "rate_limited",
  "unavailable",
  "internal",
]);
export type FleetAdminErrorCode = z.infer<typeof FleetAdminErrorCodeSchema>;

export const FleetAdminErrorResponseSchema = z.strictObject({ error: FleetAdminErrorCodeSchema });

export const FleetAdminSessionResponseSchema = z.strictObject({
  actorId: ClerkUserIdSchema,
  role: FleetRoleSchema,
  permissions: z.array(FleetPermissionSchema).max(16),
  features: z.strictObject({ panel: z.boolean(), money: z.boolean() }),
});
export type FleetAdminSessionResponse = z.infer<typeof FleetAdminSessionResponseSchema>;

export const FleetGrantBootstrapRequestSchema = z.strictObject({ clerkUserId: ClerkUserIdSchema });
export const FleetAppBuildBootstrapRequestSchema = z.strictObject({
  ownerClerkUserId: ClerkUserIdSchema,
  appId: FleetAppIdSchema,
  buildId: FleetBuildIdSchema,
});

// ---------------------------------------------------------------------------
// Read API (spec 2731 §4 and §5.1)

export const FleetStateSchema = z.enum([
  "running",
  "sleeping",
  "billing_suspended",
  "transitioning",
  "provisioning",
  "failed",
  "stopped",
  "other",
]);
export type FleetState = z.infer<typeof FleetStateSchema>;

const TRANSITIONING = new Set(["suspending", "resuming", "resizing", "recovering"]);

/**
 * The one definition of a machine's fleet state. `freeOwner` means the owner's
 * stored entitlement is the free plan with no active override, the same rule
 * the metal sleeper uses. The platform's SQL twin is tested against this.
 */
export function deriveFleetState(input: { status: string; substrate: string; freeOwner: boolean }): FleetState {
  if (input.status === "running") return "running";
  if (input.status === "suspended") {
    return input.substrate === "metal" && input.freeOwner ? "sleeping" : "billing_suspended";
  }
  if (TRANSITIONING.has(input.status)) return "transitioning";
  if (input.status === "provisioning" || input.status === "failed" || input.status === "stopped") return input.status;
  return "other";
}

export const FleetSubstrateSchema = z.enum(["vps", "metal", "container"]);
const IsoSchema = z.string().max(64);
const ShortText = z.string().max(128);

export const FleetStateCountsSchema = z.partialRecord(FleetStateSchema, z.number().int().nonnegative());

export const FleetHostSummarySchema = z.strictObject({
  id: ShortText,
  name: ShortText,
  status: z.enum(["active", "draining", "down"]),
  memoryCapacityMib: z.number().int().nonnegative(),
  admissionCeilingMib: z.number().int().nonnegative(),
  stale: z.boolean(),
  latest: z.strictObject({
    sampledAt: IsoSchema,
    cpuPercent: z.number().nullable(),
    load1: z.number().nullable(),
    memTotalMiB: z.number().nullable(),
    memAvailableMiB: z.number().nullable(),
    poolFreeBytes: z.number().nullable(),
    thinDataPercent: z.number().nullable(),
    thinMetaPercent: z.number().nullable(),
    runningVms: z.number().int(),
    suspendedVms: z.number().int(),
  }).nullable(),
});
export type FleetHostSummary = z.infer<typeof FleetHostSummarySchema>;

export const FleetOverviewResponseSchema = z.strictObject({
  generatedAt: IsoSchema,
  states: z.strictObject({ metal: FleetStateCountsSchema, vps: FleetStateCountsSchema }),
  hosts: z.array(FleetHostSummarySchema).max(256),
  hetzner: z.array(z.strictObject({ serverType: ShortText, location: ShortText, state: FleetStateSchema, count: z.number().int() })).max(500),
  freeTier: z.strictObject({ owners: z.number().int(), running: z.number().int(), invitesPending: z.number().int() }),
  alerts: z.strictObject({
    staleHosts: z.array(ShortText).max(256),
    wakeFailures: z.number().int(),
    failedProvisions24h: z.number().int(),
  }),
});
export type FleetOverviewResponse = z.infer<typeof FleetOverviewResponseSchema>;

export const FleetHostRangeSchema = z.enum(["1h", "24h", "14d"]);
export const FleetHostSeriesPointSchema = z.strictObject({
  at: IsoSchema,
  cpuPercent: z.number().nullable(),
  memAvailableMiB: z.number().nullable(),
  runningVms: z.number().nullable(),
  suspendedVms: z.number().nullable(),
});
export const FleetHostDetailResponseSchema = z.strictObject({
  host: FleetHostSummarySchema,
  series: z.array(FleetHostSeriesPointSchema).max(500),
});

export const FleetVmListQuerySchema = z.strictObject({
  substrate: z.enum(["vps", "metal"]).optional(),
  state: FleetStateSchema.optional(),
  hostId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).optional(),
  plan: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/).optional(),
  class: z.enum(["customer", "preview", "private-preview"]).optional(),
  q: z.string().trim().min(1).max(254).optional(),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type FleetVmListQuery = z.infer<typeof FleetVmListQuerySchema>;

export const FleetVmSummarySchema = z.strictObject({
  machineId: FleetMachineIdSchema,
  handle: ShortText,
  ownerClerkUserId: z.string().max(160),
  ownerEmail: z.string().max(254).nullable(),
  plan: ShortText.nullable(),
  substrate: FleetSubstrateSchema,
  hostId: ShortText.nullable(),
  serverType: ShortText.nullable(),
  location: ShortText.nullable(),
  status: ShortText,
  state: FleetStateSchema,
  lastActivityAt: IsoSchema.nullable(),
  awakeSince: IsoSchema.nullable(),
  nextWakeAt: IsoSchema.nullable(),
  wakeFailures: z.number().int(),
  provisionedAt: IsoSchema,
});
export type FleetVmSummary = z.infer<typeof FleetVmSummarySchema>;

export const FleetVmListResponseSchema = z.strictObject({
  vms: z.array(FleetVmSummarySchema).max(100),
  nextCursor: z.string().max(512).nullable(),
});

export const FleetVmDetailResponseSchema = z.strictObject({
  vm: FleetVmSummarySchema.extend({
    runtimeSlot: ShortText,
    provisioningClass: ShortText,
    generation: z.number().int(),
    imageVersion: ShortText.nullable(),
    failureCode: ShortText.nullable(),
    failureAt: IsoSchema.nullable(),
    idleGuardAt: IsoSchema.nullable(),
  }),
});

export const FleetPanelSchema = z.enum(["live", "metrics", "usage", "clerk", "stripe", "posthog"]);
export type FleetPanel = z.infer<typeof FleetPanelSchema>;

/** Panels each need their own permission (spec 2731 §5.1). */
export const FLEET_PANEL_PERMISSION: Readonly<Record<FleetPanel, FleetPermission>> = Object.freeze({
  live: "fleet:read",
  metrics: "fleet:read",
  usage: "fleet:read",
  clerk: "fleet:pii",
  posthog: "fleet:pii",
  stripe: "fleet:billing",
});

export const FleetLivePanelSchema = z.strictObject({
  panel: z.literal("live"),
  substrate: FleetSubstrateSchema,
  state: ShortText.nullable(),
  detail: z.record(z.string(), z.union([z.string().max(128), z.number(), z.null()])),
});
export const FleetMetricsPanelSchema = z.strictObject({
  panel: z.literal("metrics"),
  points: z.array(z.strictObject({
    at: IsoSchema,
    actualMiB: z.number().nullable(),
    availableMiB: z.number().nullable(),
    psiSome10: z.number().nullable(),
    cpuPercent: z.number().nullable(),
  })).max(500),
});
export const FleetUsagePanelSchema = z.strictObject({
  panel: z.literal("usage"),
  monthSpentMicrousd: z.number().int().nonnegative(),
  monthReservedMicrousd: z.number().int().nonnegative(),
  todayFreeSpentMicrousd: z.number().int().nonnegative(),
});
export const FleetClerkPanelSchema = z.strictObject({
  panel: z.literal("clerk"),
  name: z.string().max(240).nullable(),
  email: z.string().max(254).nullable(),
  createdAt: IsoSchema.nullable(),
  lastSignInAt: IsoSchema.nullable(),
  banned: z.boolean(),
  locked: z.boolean(),
});
export const FleetStripePanelSchema = z.strictObject({
  panel: z.literal("stripe"),
  customerId: z.string().max(255).nullable(),
  subscriptions: z.array(z.strictObject({
    id: z.string().max(255),
    planSlug: ShortText,
    status: ShortText,
    currentPeriodEnd: IsoSchema.nullable(),
    unitAmountMinor: z.number().int().nullable(),
    currency: z.string().max(8).nullable(),
  })).max(20),
  charges: z.array(z.strictObject({
    id: z.string().max(255),
    amountMinor: z.number().int(),
    amountRefundedMinor: z.number().int(),
    currency: z.string().max(8),
    status: ShortText,
    createdAt: IsoSchema,
    disputed: z.boolean(),
  })).max(10),
});
export const FleetPostHogPanelSchema = z.strictObject({
  panel: z.literal("posthog"),
  lastSeenAt: IsoSchema.nullable(),
  events7d: z.number().int().nonnegative(),
  sessions7d: z.number().int().nonnegative(),
  recent: z.array(z.strictObject({ event: z.string().max(200), at: IsoSchema })).max(20),
});
export const FleetPanelResponseSchema = z.discriminatedUnion("panel", [
  FleetLivePanelSchema,
  FleetMetricsPanelSchema,
  FleetUsagePanelSchema,
  FleetClerkPanelSchema,
  FleetStripePanelSchema,
  FleetPostHogPanelSchema,
]);
export type FleetPanelResponse = z.infer<typeof FleetPanelResponseSchema>;

export const FleetActionSummarySchema = z.strictObject({
  actionId: z.string().max(80),
  actorClerkUserId: z.string().max(160),
  type: z.string().max(64),
  targetKind: z.string().max(16),
  targetId: z.string().max(256),
  status: z.string().max(16),
  resultCode: z.string().max(64).nullable(),
  reasonCode: z.string().max(32),
  createdAt: IsoSchema,
  completedAt: IsoSchema.nullable(),
});
export const FleetActionListQuerySchema = z.strictObject({
  actor: ClerkUserIdSchema.optional(),
  machineId: FleetMachineIdSchema.optional(),
  status: z.enum(["prepared", "executing", "succeeded", "failed", "refused", "expired"]).optional(),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export const FleetActionListResponseSchema = z.strictObject({
  actions: z.array(FleetActionSummarySchema).max(100),
  nextCursor: z.string().max(512).nullable(),
});

/** Masks an email for roles without `fleet:pii`: `h***@example.com`. */
export function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const at = email.lastIndexOf("@");
  if (at <= 0) return "***";
  return `${email[0]}***${email.slice(at)}`;
}
