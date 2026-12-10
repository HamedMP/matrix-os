/**
 * `fleetPermissionsFor` (spec 2789 R-41, §9 "FDE limits"; WS-16 expects it as
 * `fleetPermissions(role)`). Pure: one table over org role × FDE engagement state.
 * An FDE never reads members' chats, files or brain, and never decides the payer.
 */
import type { FdeEngagementState, FleetPermission } from "@matrix-os/contracts";

const ADMIN: readonly FleetPermission[] = ["fleet.read", "fleet.provision", "fleet.rollout", "apps.install", "billing.payer.request", "billing.payer.decide"];
const FDE_ACTIVE: readonly FleetPermission[] = ["fleet.read", "fleet.provision", "fleet.rollout", "apps.install", "billing.payer.request"];
const FDE_READONLY: readonly FleetPermission[] = ["fleet.read"];

export function fleetPermissionsFor(input: {
  role: "org:admin" | "org:member" | null;
  engagement: FdeEngagementState | null;
}): ReadonlySet<FleetPermission> {
  // An FDE is an FDE first: their org role (always member) never widens it, and an admin who is
  // also an FDE on this org cannot decide the payer (spec 2789 R-46).
  if (input.engagement === "active") return new Set(FDE_ACTIVE);
  if (input.engagement === "readonly") return new Set(FDE_READONLY);
  if (input.engagement === "invited" || input.engagement === "ended") return new Set();
  if (input.role === "org:admin") return new Set(ADMIN);
  return new Set();
}
