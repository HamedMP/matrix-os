import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import { StudioRailGetInputSchema, StudioRailPrefsV1Schema, StudioRailSetInputSchema } from "#studio/rail-prefs";

/**
 * Customize the rail (D66, spec 2781 R7). The signed-in owner's rail order and pins, one platform
 * row per account. The platform derives the owner from the session; no input names one. Only the
 * owner's own Studio hosts use these, so nothing is grantable to apps, views or tokens.
 * `studio.rail.set` returns the committed preferences, or the `conflict` error for a stale
 * `baseRevision` (including the losing one of two first writes).
 *
 * `studio.rail.events` (a committed revision; `StudioRailEventSchema`) is added with WS-2's A4/S5
 * platform stream route, so the registry never advertises a stream nothing serves.
 */
export const SCOPES = {
  "studio.rail.read": { tier: "ordinary", title: "See how you arranged the Studio rail", warning: "" },
  "studio.rail.write": { tier: "ordinary", title: "Rearrange the Studio rail", warning: "" },
} as const satisfies Record<string, AppOsScopeDefinition>;

export const OPERATIONS = {
  "studio.rail.get": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "studio.rail.read",
    input: StudioRailGetInputSchema,
    output: StudioRailPrefsV1Schema,
  },
  "studio.rail.set": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "studio.rail.write",
    input: StudioRailSetInputSchema,
    output: StudioRailPrefsV1Schema,
  },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

export const BINDINGS = {
  "studio.rail.get": { title: "Read your Studio rail", stability: "beta", grantableTo: [], http: true },
  "studio.rail.set": { title: "Save your Studio rail", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<string, PublicApiBinding>;
