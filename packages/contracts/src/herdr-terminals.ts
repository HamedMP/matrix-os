// Herdr sessions shown inside Matrix (spec 2701): the terminals held by the
// owner's own herdr-core, listed and attached through the gateway. Shared by
// the gateway, the shell, Electron Desktop and the CLI.
//
// Consumed as raw TS source by plain Node: import only from packages, never
// from "./module.js" siblings.
import { z } from "zod/v4";

/**
 * The workspace every Herdr terminal reports under in Matrix terminal refs, so
 * terminal verbs, events and attention treat it like any other tab. It has the
 * canonical `tws_` shape, ends in "herdr" in hex, and is never minted by the
 * terminal runtime (its ids are random).
 */
export const HERDR_TERMINAL_WORKSPACE_ID = "tws_00000000000000000000006865726472";

/** Herdr’s pinned base-30 terminal counter, without a machine qualifier. */
const HerdrSessionId = "t[1-9][0-9bcdfghjkmnpqrstvwxyz]{0,6}";
export const HerdrSessionIdSchema = z.string().regex(new RegExp(`^${HerdrSessionId}$`));
export const HerdrNativeTerminalAddressSchema = z.string().regex(new RegExp(`^(?:[a-z0-9][a-z0-9._-]{0,31}/)?${HerdrSessionId}$`));

export const HerdrAvailabilitySchema = z.enum(["not-installed", "unsupported", "unavailable", "ready"]);
export type HerdrAvailability = z.infer<typeof HerdrAvailabilitySchema>;

export const HerdrSessionStatusSchema = z.enum(["idle", "working", "done", "blocked", "error"]);
export type HerdrSessionStatus = z.infer<typeof HerdrSessionStatusSchema>;

export const HERDR_SESSION_LIST_MAX = 500;

const SAFE_TEXT = /^[^\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]*$/;

export const HerdrSessionSchema = z.strictObject({
  id: HerdrSessionIdSchema,
  /** The Matrix tab id for this terminal under HERDR_TERMINAL_WORKSPACE_ID. */
  tabId: z.string().regex(/^tt_[0-9a-f]{32}$/),
  title: z.string().min(1).max(256).regex(SAFE_TEXT),
  status: HerdrSessionStatusSchema.nullable(),
  statusMessage: z.string().max(200).regex(SAFE_TEXT).optional(),
});
export type HerdrSession = z.infer<typeof HerdrSessionSchema>;

export const HerdrSessionListSchema = z.strictObject({
  available: z.boolean(),
  status: HerdrAvailabilitySchema,
  sessions: z.array(HerdrSessionSchema).max(HERDR_SESSION_LIST_MAX),
});
export type HerdrSessionList = z.infer<typeof HerdrSessionListSchema>;

/** Whether a terminal ref names a Herdr terminal rather than a Matrix one. */
export function isHerdrTerminalRef(ref: { workspaceId: string } | null | undefined): boolean {
  return ref?.workspaceId === HERDR_TERMINAL_WORKSPACE_ID;
}

/** The "Herdr sessions" group is shown only for a reachable core with at least one terminal (spec 2701 decision 2). */
export function shouldShowHerdrSessions(list: HerdrSessionList | null | undefined): boolean {
  return list?.available === true && list.sessions.length > 0;
}

/** Identifies the allocated namespace only. Admission still requires a runtime-owned record. */
export function isHostedAdoptedHerdrWorkspaceId(id: string): boolean {
  return /^tws_4845524452414450[a-f0-9]{16}$/.test(id);
}

export const HostedHerdrGroupIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const NativeLabelSchema = z.string().min(1).max(120).regex(SAFE_TEXT);
/** Available on the explicit hosted Herdr row stream. */
export const HostedHerdrSidebarSchema = z.strictObject({
  incarnation: z.string().regex(/^ti_[a-f0-9]{32}$/),
  paneId: HerdrSessionIdSchema,
  workspaceTab: z.strictObject({
    workspaceId: HostedHerdrGroupIdSchema, tabId: HostedHerdrGroupIdSchema,
    workspaceName: NativeLabelSchema.optional(), tabName: NativeLabelSchema.optional(),
  }),
  foreground: z.strictObject({
    name: NativeLabelSchema,
    agent: z.enum(["claude", "codex", "hermes", "opencode", "pi", "antigravity"]).optional(),
  }).optional(),
  agentSessionTitle: NativeLabelSchema.optional(),
});
export type HostedHerdrSidebar = z.infer<typeof HostedHerdrSidebarSchema>;
