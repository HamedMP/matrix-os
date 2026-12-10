import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import {
  AttentionCountsInputSchema,
  AttentionCountsOutputSchema,
  AttentionGetInputSchema,
  AttentionGetOutputSchema,
  AttentionListInputSchema,
  AttentionListOutputSchema,
  AttentionSetInputSchema,
  AttentionSetOutputSchema,
  AttentionUndoInputSchema,
  AttentionUndoOutputSchema,
} from "#studio/attention";

/**
 * Attention shelves (Hamed 14:3x; Figma 97.7 / 97.9): the signed-in owner's snooze, settle and Archive state for
 * chats, terminals and agents, owner-global. The platform derives the owner from the session; no input names one.
 * Only the owner's own Studio hosts, CLI and agents acting as the owner use these, so nothing is grantable. A stale
 * undo answers `conflict`; a snooze in the past or past a year answers `invalid_request`.
 */
export const SCOPES = {
  "studio.attention.read": { tier: "ordinary", title: "See what you snoozed, settled and archived in Studio", warning: "" },
  "studio.attention.write": { tier: "ordinary", title: "Snooze, settle and archive your Studio chats, terminals and agents", warning: "" },
} as const satisfies Record<string, AppOsScopeDefinition>;

export const OPERATIONS = {
  "studio.attention.get": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "studio.attention.read",
    input: AttentionGetInputSchema, output: AttentionGetOutputSchema,
  },
  "studio.attention.list": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "studio.attention.read",
    input: AttentionListInputSchema, output: AttentionListOutputSchema,
  },
  "studio.attention.counts": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "studio.attention.read",
    input: AttentionCountsInputSchema, output: AttentionCountsOutputSchema,
  },
  "studio.attention.set": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "studio.attention.write",
    input: AttentionSetInputSchema, output: AttentionSetOutputSchema,
  },
  "studio.attention.undo": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "studio.attention.write",
    input: AttentionUndoInputSchema, output: AttentionUndoOutputSchema,
  },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

export const BINDINGS = {
  "studio.attention.get": { title: "Read the shelf state of your Studio items", stability: "beta", grantableTo: [], http: true },
  "studio.attention.list": { title: "List your snoozed, settled or archived Studio items", stability: "beta", grantableTo: [], http: true },
  "studio.attention.counts": { title: "Count your archived and snoozed Studio items", stability: "beta", grantableTo: [], http: true },
  "studio.attention.set": { title: "Snooze, wake, settle or archive a Studio item", stability: "beta", grantableTo: [], http: true },
  "studio.attention.undo": { title: "Undo a shelf change on a Studio item", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<string, PublicApiBinding>;
