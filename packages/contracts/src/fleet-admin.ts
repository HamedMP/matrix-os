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
