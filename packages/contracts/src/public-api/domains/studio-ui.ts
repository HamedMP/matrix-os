import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import { UiConfigPatchInputSchema, UiConfigSchemas, UiConfigSurfaceSchema } from "#studio/ui-config";
import { SidebarUiConfigV2Schema } from "#studio/ui-config-sidebar-v2";

/**
 * Composable UI (Hamed 14:0x): the signed-in owner's sidebar, rail, tabs and status bar config,
 * owner-global (follows the account across computers, D66). The platform derives the owner from
 * the session; no input names one. Only the owner's own Studio hosts, CLI and agents acting as the
 * owner use these, so nothing is grantable to apps, views or tokens. Writes take `baseRevision`
 * and answer the `conflict` error when it is stale; an invalid patch is `invalid_request`.
 */
export const SCOPES = {
  "studio.ui.read": { tier: "ordinary", title: "See how you arranged Studio", warning: "" },
  "studio.ui.write": { tier: "ordinary", title: "Rearrange Studio's sidebar, rail, tabs and status bar", warning: "" },
} as const satisfies Record<string, AppOsScopeDefinition>;

const Revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const LegacySurface = { surface: UiConfigSurfaceSchema };
const VersionedSidebar = { surface: z.literal("sidebar"), sidebarConfigVersion: z.literal(2) };
export const StudioUiGetInputSchema = z.union([z.strictObject(LegacySurface), z.strictObject(VersionedSidebar)]);
export const StudioUiPatchInputSchema = z.union([
  z.strictObject({ ...LegacySurface, ...UiConfigPatchInputSchema.shape }),
  z.strictObject({ ...VersionedSidebar, ...UiConfigPatchInputSchema.shape }),
]);
export const StudioUiRevisionInputSchema = z.union([
  z.strictObject({ ...LegacySurface, baseRevision: Revision }),
  z.strictObject({ ...VersionedSidebar, baseRevision: Revision }),
]);
export const StudioUiConfigOutputSchema = z.union([
  UiConfigSchemas.sidebar, SidebarUiConfigV2Schema, UiConfigSchemas.rail, UiConfigSchemas.tabs, UiConfigSchemas.statusbar,
]);

export type StudioUiSelection = z.infer<typeof StudioUiGetInputSchema>;

/** Use the request that passed the operation input schema to select one response schema. */
export function studioUiResponseSchema(selection: StudioUiSelection) {
  return "sidebarConfigVersion" in selection ? SidebarUiConfigV2Schema : UiConfigSchemas[selection.surface];
}

export const OPERATIONS = {
  "studio.ui.get": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "studio.ui.read",
    input: StudioUiGetInputSchema, output: StudioUiConfigOutputSchema,
  },
  "studio.ui.patch": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "studio.ui.write",
    input: StudioUiPatchInputSchema, output: StudioUiConfigOutputSchema,
  },
  "studio.ui.undo": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "studio.ui.write",
    input: StudioUiRevisionInputSchema, output: StudioUiConfigOutputSchema,
  },
  "studio.ui.reset": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "studio.ui.write",
    input: StudioUiRevisionInputSchema, output: StudioUiConfigOutputSchema,
  },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

export type StudioUiOperationName = keyof typeof OPERATIONS;

export function isStudioUiOperation(name: string): name is StudioUiOperationName {
  return Object.hasOwn(OPERATIONS, name);
}

export const BINDINGS = {
  "studio.ui.get": { title: "Read your Studio layout config", stability: "beta", grantableTo: [], http: true },
  "studio.ui.patch": { title: "Change your Studio layout config", stability: "beta", grantableTo: [], http: true },
  "studio.ui.undo": { title: "Undo your last Studio layout change", stability: "beta", grantableTo: [], http: true },
  "studio.ui.reset": { title: "Reset your Studio layout config", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<string, PublicApiBinding>;
