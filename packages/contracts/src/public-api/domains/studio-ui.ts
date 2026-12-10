import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import { UiConfigPatchInputSchema, UiConfigSchemas, UiConfigSurfaceSchema } from "#studio/ui-config";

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
export const StudioUiGetInputSchema = z.strictObject({ surface: UiConfigSurfaceSchema });
export const StudioUiPatchInputSchema = z.strictObject({ surface: UiConfigSurfaceSchema, ...UiConfigPatchInputSchema.shape });
export const StudioUiRevisionInputSchema = z.strictObject({ surface: UiConfigSurfaceSchema, baseRevision: Revision });
export const StudioUiConfigOutputSchema = z.union([UiConfigSchemas.sidebar, UiConfigSchemas.rail, UiConfigSchemas.tabs, UiConfigSchemas.statusbar]);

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

export const BINDINGS = {
  "studio.ui.get": { title: "Read your Studio layout config", stability: "beta", grantableTo: [], http: true },
  "studio.ui.patch": { title: "Change your Studio layout config", stability: "beta", grantableTo: [], http: true },
  "studio.ui.undo": { title: "Undo your last Studio layout change", stability: "beta", grantableTo: [], http: true },
  "studio.ui.reset": { title: "Reset your Studio layout config", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<string, PublicApiBinding>;
