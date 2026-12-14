import { z } from "zod/v4";
import { OwnedMachineRuntimeSlotSchema, OwnedMachineDisplayNameSchema, OwnedMachineNameSchema } from "#owned-machine";
import { AppGenerateContextSchema } from "#app-ai";
import { APP_OS_ERROR_MESSAGES, AppOsErrorCodeSchema } from "#app-os/protocol";
import { APP_OS_RISKY_SCOPE_NAMES, type AppOsScope } from "#app-os/scopes";
import {
  MatrixComputerSchema,
  ProjectIdSchema,
  SafeDisplayStringSchema,
  TerminalGridSizeSchema,
  TerminalRefSchema,
  TerminalTabClientFrameSchema,
  TerminalTabStatusSchema,
  TerminalWorkspaceIdSchema,
} from "#contracts-root";
import { isHerdrTerminalRef } from "#herdr-terminals";
import { SystemDescriptionSchema } from "#public-api/system";
import { DOMAIN_OPERATIONS } from "#public-api/domains/index";
import { HexColorSchema, ThemeActiveSchema, ThemeIdSchema, ThemeListSchema } from "#theme-file";
import { ApiTokenListSchema, ExternalActionSchema } from "#public-api/tokens";
import { StreamCursorSchema, StreamSubscribeInputSchema } from "#public-api/stream";
import {
  ViewIdSchema, ViewInstallPreviewSchema, ViewInstallResultSchema, ViewInstallSourceSchema, ViewListSchema, ViewStateDocumentSchema, ViewStateSchema,
  ViewUninstallResultSchema,
} from "#view-registry";

// Registry consumers validate payloads and generate JSON Schema. The concrete
// entries retain their inferred schema types for named SDK operations.
type AppOsSchema = z.core.$ZodType & Pick<z.ZodType, "safeParse">;

/**
 * The operations apps can use. Names and schemas are a public contract: fields
 * may be added, anything else needs a new operation name. `input` and `send`
 * are strict. `output` and `event` keep only their own fields, so parsing a
 * native reply with them projects it.
 */
interface AppOsOperationBase {
  since: number;
  /**
   * `host` is for things only the shell knows, such as open windows.
   * `platform` is served by the Matrix platform, not a computer (spec 2773 A2).
   */
  target: "gateway" | "host" | "platform";
  surfaces: "all";
  /**
   * The weakest scope that makes the operation usable, or null when only the
   * input names one. `requiredAppOsScope` decides each request.
   */
  scope: AppOsScope | null;
  input: AppOsSchema;
}
export type AppOsOperation =
  | (AppOsOperationBase & { kind: "call"; output: AppOsSchema })
  | (AppOsOperationBase & { kind: "subscribe"; event: AppOsSchema; send?: AppOsSchema });

const NonNegative = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** Nested output objects list their own fields, so a native addition neither reaches apps nor breaks them. */
const PublicSizeSchema = z.object({ cols: TerminalGridSizeSchema.shape.cols, rows: TerminalGridSizeSchema.shape.rows });
/** Herdr terminals are not part of the App OS API. */
export const AppOsTerminalRefSchema = z.object({ workspaceId: TerminalRefSchema.shape.workspaceId, tabId: TerminalRefSchema.shape.tabId })
  .refine((ref) => !isHerdrTerminalRef(ref));

/**
 * Native tabs carry `workspaceId` and `id`. The gateway turns them into `ref`
 * and leaves out Herdr tabs before parsing with this schema.
 */
const TerminalListSchema = z.object({
  workspaces: z.array(z.object({
    id: TerminalWorkspaceIdSchema,
    scope: z.enum(["main", "project"]),
    projectId: ProjectIdSchema.optional(),
    status: z.enum(["maintenance", "starting", "running", "degraded", "stopped"]),
    tabs: z.array(z.object({
      ref: AppOsTerminalRefSchema,
      name: SafeDisplayStringSchema,
      status: TerminalTabStatusSchema,
      exitCode: z.number().int().nullable().optional(),
    })).max(10_000),
  })).max(10_000),
});

const AgentStatusSchema = z.enum(["idle", "working", "done", "blocked", "error"]);
/** Names and status only: no working folder and no agent message text. */
const TerminalTabFactsSchema = z.object({
  ref: AppOsTerminalRefSchema,
  name: SafeDisplayStringSchema,
  projectId: ProjectIdSchema.optional(),
  state: z.enum(["live", "finished"]),
  exitCode: z.number().int().nullable().optional(),
  agentStatus: AgentStatusSchema.optional(),
});
/** A terminal workspace change, projected to public metadata. */
export const AppOsTerminalChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("created"), ref: AppOsTerminalRefSchema, tab: TerminalTabFactsSchema }),
  z.object({ kind: z.literal("removed"), ref: AppOsTerminalRefSchema }),
  z.object({ kind: z.literal("finished"), ref: AppOsTerminalRefSchema, exitCode: z.number().int().nullable() }),
  z.object({ kind: z.literal("status"), ref: AppOsTerminalRefSchema, status: AgentStatusSchema.nullable() }),
  z.object({ kind: z.literal("title"), ref: AppOsTerminalRefSchema, name: SafeDisplayStringSchema }),
]);
/**
 * Projection of the gateway's terminal event frames. Its `attention`,
 * `heartbeat` and `shutdown` frames are not sent to apps; a shutdown closes
 * the stream with `unavailable`.
 */
export const AppOsTerminalEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), seq: NonNegative, tabs: z.array(TerminalTabFactsSchema).max(10_240) }),
  z.object({
    type: z.literal("event"),
    seq: NonNegative,
    event: AppOsTerminalChangeSchema,
  }),
  /** Some changes were skipped; a new snapshot follows. */
  z.object({ type: z.literal("missed"), seq: NonNegative }),
]);

export const AppOsTerminalAttachInputSchema = z.strictObject({
  /** A Herdr ref is valid here; the gateway answers it with `not_found`. */
  ref: TerminalRefSchema,
  mode: z.enum(["observe", "control"]),
  cols: TerminalGridSizeSchema.shape.cols,
  rows: TerminalGridSizeSchema.shape.rows,
  /**
   * The next output sequence the app expects. The stream still starts with the
   * current snapshot and goes on live: it does not replay missed output.
   */
  fromSeq: NonNegative.optional(),
});

/** Native limits of the two input frames, reused so they cannot differ. */
function nativeFrame<T extends "input" | "binary">(type: T) {
  const option = TerminalTabClientFrameSchema.options.find((candidate) => candidate.shape.type.value === type);
  if (!option) throw new Error("Terminal frame contract is missing");
  return option as Extract<(typeof TerminalTabClientFrameSchema.options)[number], { shape: { type: z.ZodLiteral<T> } }>;
}
/** Frames an app sends. The gateway adds `terminalRef`, which the stream fixed when it opened. */
export const AppOsTerminalSendSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("input"), data: nativeFrame("input").shape.data }),
  z.strictObject({ type: z.literal("binary"), dataBase64: nativeFrame("binary").shape.dataBase64 }),
  z.strictObject({ type: z.literal("resize"), size: TerminalGridSizeSchema, mode: z.literal("soft").default("soft") }),
]);

/**
 * Projection of `TerminalTabServerFrameSchema`. The gateway maps its `error`
 * and `safe-error` frames to an App OS error code, and drops `scroll-state`
 * and `pong`.
 */
export const AppOsTerminalFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("attached"), canonicalSize: PublicSizeSchema, nextSeq: NonNegative,
    ownership: z.enum(["writer", "observer"]).optional(),
  }),
  z.object({
    type: z.literal("snapshot"), canonicalSize: PublicSizeSchema, seq: NonNegative,
    ansi: z.string().max(5 * 1024 * 1024),
    viewport: z.object({ top: NonNegative, rows: z.number().int().min(1).max(200) }),
    /** Advances only when the snapshot replaces what is on screen. */
    presentationRevision: NonNegative.optional(),
  }),
  z.object({ type: z.literal("output"), seq: NonNegative, data: z.string().min(1).max(64 * 1024) }),
  z.object({ type: z.literal("replay-start"), fromSeq: NonNegative }),
  z.object({ type: z.literal("replay-evicted"), fromSeq: NonNegative, nextSeq: NonNegative }),
  z.object({ type: z.literal("replay-gap"), fromSeq: NonNegative, nextSeq: NonNegative }),
  z.object({ type: z.literal("replay-end"), nextSeq: NonNegative, toSeq: NonNegative.nullable().optional() }),
  z.object({ type: z.literal("canonical-size"), canonicalSize: PublicSizeSchema }),
  /** Another client took over input. Attach again to take it back. */
  z.object({ type: z.literal("lease-revoked") }),
  z.object({ type: z.literal("exit"), exitCode: z.number().int().nullable() }),
  /** The message always becomes the fixed one of the code. */
  z.object({ type: z.literal("error"), code: AppOsErrorCodeSchema, message: z.string() })
    .overwrite((frame) => ({ ...frame, message: APP_OS_ERROR_MESSAGES[frame.code] })),
]);

/** Platform computer inventory (spec 2773 A2). The cursor is opaque. */
export const MAX_COMPUTERS_PAGE = 50;
export const ComputersListInputSchema = z.strictObject({
  includeHostedRegion: z.boolean().optional(),
  after: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/).optional(),
  limit: z.number().int().min(1).max(MAX_COMPUTERS_PAGE).optional(),
});
export const ComputersListOutputSchema = z.object({
  items: z.array(MatrixComputerSchema).max(MAX_COMPUTERS_PAGE),
  nextCursor: z.string().min(1).max(64).nullable(),
});
export const ComputersGetInputSchema = z.strictObject({
  computer: z.string().min(1).max(32).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/),
  includeShareBaseUrl: z.literal(true).optional(),
});
const ShareableComputerSchema = MatrixComputerSchema.safeExtend({
  /** Public Chat snapshot directory. Resolve the token relative to this URL. */
  shareBaseUrl: z.url({ protocol: /^https$/ }).optional(),
});

const PermissionRequestSchema = z.strictObject({ scope: z.enum(APP_OS_RISKY_SCOPE_NAMES) });

const coreOperations = {
  /**
   * Asks for one risky power the app declares, for powers no other operation
   * uses, such as `apps.write`. Needs that power itself, so the usual approval
   * answers it.
   */
  "permissions.request": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    input: PermissionRequestSchema,
    output: z.object({ granted: z.literal(true) }),
  },
  /** Admission for `generate()` and `navigate()`. The host starts the task after it is accepted. */
  "kernel.submit": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.run",
    input: z.strictObject({ context: AppGenerateContextSchema }),
    output: z.object({ accepted: z.literal(true) }),
  },
  "terminal.tabs.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "terminal.list",
    input: z.strictObject({}),
    output: TerminalListSchema,
  },
  "terminal.events": {
    since: 1, kind: "subscribe", target: "gateway", surfaces: "all", scope: "terminal.list",
    input: z.strictObject({}),
    event: AppOsTerminalEventSchema,
  },
  "terminal.tab.attach": {
    since: 1, kind: "subscribe", target: "gateway", surfaces: "all", scope: "terminal.observe",
    input: AppOsTerminalAttachInputSchema,
    event: AppOsTerminalFrameSchema,
    send: AppOsTerminalSendSchema,
  },
  "computers.list": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "computers.read",
    input: ComputersListInputSchema,
    output: ComputersListOutputSchema,
  },
  "computers.health": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "computers.read",
    input: z.strictObject({ runtimeSlot: ComputersGetInputSchema.shape.computer }),
    output: z.strictObject({
      runtimeSlot: ComputersGetInputSchema.shape.computer, heartbeatAgeMs: z.number().int().nonnegative().nullable(),
      updateChannel: z.enum(["dev", "canary", "beta", "stable"]).nullable(),
      runningVersion: z.string().max(128).nullable(), installedVersion: z.string().max(128).nullable(),
      /** Is the running release different from the one installed on disk? */
      versionDrift: z.boolean().nullable(),
    }),
  },
  "computers.update": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "computers.manage",
    input: z.strictObject({ runtimeSlot: OwnedMachineRuntimeSlotSchema, label: OwnedMachineNameSchema }),
    output: z.strictObject({ runtimeSlot: OwnedMachineRuntimeSlotSchema, label: OwnedMachineDisplayNameSchema }),
  },
  "computers.remove": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "computers.manage",
    input: z.strictObject({ runtimeSlot: OwnedMachineRuntimeSlotSchema, confirmName: OwnedMachineDisplayNameSchema }),
    output: z.strictObject({ runtimeSlot: OwnedMachineRuntimeSlotSchema, removed: z.literal(true) }),
  },
  "computers.get": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "computers.read",
    input: ComputersGetInputSchema,
    output: ShareableComputerSchema,
  },
  /** The view registry (spec 2773 V1-V4). */
  "views.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "views.state",
    input: z.strictObject({}),
    output: ViewListSchema.extend({ cursor: StreamCursorSchema.optional() }),
  },
  "views.events": {
    since: 1, kind: "subscribe", target: "gateway", surfaces: "all", scope: "views.state",
    input: StreamSubscribeInputSchema,
    event: z.strictObject({ view: ViewIdSchema, revision: z.number().int().positive() }),
  },
  "views.state.get": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "views.state",
    input: z.strictObject({ view: ViewIdSchema }),
    output: ViewStateSchema,
  },
  /** Revision-checked; a stale `baseRevision` answers `conflict`. */
  "views.state.patch": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "views.state.write",
    input: z.strictObject({ view: ViewIdSchema, baseRevision: z.number().int().min(0), document: ViewStateDocumentSchema }),
    output: z.object({ view: ViewIdSchema, revision: z.number().int().min(1) }),
  },
  "views.enable": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "views.install",
    input: z.strictObject({ view: ViewIdSchema }),
    output: z.object({ view: ViewIdSchema, enabled: z.boolean() }),
  },
  "views.disable": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "views.install",
    input: z.strictObject({ view: ViewIdSchema }),
    output: z.object({ view: ViewIdSchema, enabled: z.boolean() }),
  },
  /** Removes a view installed from Git; its files are kept 10 minutes for `views.restore`. */
  "views.uninstall": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "views.install",
    input: z.strictObject({ view: ViewIdSchema }),
    output: ViewUninstallResultSchema,
  },
  "views.restore": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "views.install",
    input: z.strictObject({ token: z.string().regex(/^vun_[a-z0-9]{24}$/) }),
    output: z.object({ app: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/) }),
  },
  /** B5 watchdog: the view host reports that a view crashed or stopped answering; the third in 10 minutes marks it crashed. */
  "views.crash.report": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "views.install",
    input: z.strictObject({ view: ViewIdSchema }),
    output: z.object({ view: ViewIdSchema, crashed: z.boolean() }),
  },
  /** B5: fetch a prebuilt view from an allowlisted Git host and show what it would get. Nothing is installed. */
  "views.install.preview": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "views.install",
    input: z.strictObject({ source: ViewInstallSourceSchema }),
    output: ViewInstallPreviewSchema,
  },
  /** Installs a preview with only the scopes the owner left on. */
  "views.install.commit": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "views.install",
    input: z.strictObject({ previewId: z.string().regex(/^vip_[a-z0-9]{24}$/), scopes: z.array(z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/)).max(64) }),
    output: ViewInstallResultSchema,
  },
  /** Themes as data (spec 2773 T1-T6). `has` filters to themes that define a layer, e.g. `terminal` for WS-1. */
  "themes.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "system.read",
    input: z.strictObject({ has: z.enum(["chrome", "terminal", "editor"]).optional() }),
    output: ThemeListSchema,
  },
  /** The applied theme and the light/dark mode signal. */
  "themes.active": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "system.read",
    input: z.strictObject({}),
    output: ThemeActiveSchema,
  },
  /** Theme files or the applied theme changed (T4: a dropped file shows within 2 s). S5 cursor stream. */
  "themes.events": {
    since: 1, kind: "subscribe", target: "gateway", surfaces: "all", scope: "system.read",
    input: StreamSubscribeInputSchema,
    event: z.object({ kind: z.enum(["catalog", "active"]) }),
  },
  /** The single writer of `system/theme.json` appearance; revision-checked. */
  "themes.apply": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "themes.write",
    input: z.strictObject({
      baseRevision: z.number().int().min(0),
      themeId: ThemeIdSchema.optional(),
      mode: z.enum(["light", "dark", "system"]).optional(),
      accent: HexColorSchema.nullable().optional(),
    }),
    output: ThemeActiveSchema,
  },
  /** External agent activity on this computer (22.3, spec 2773 K5), newest first, 50 a page. Owner only. */
  /** The owner's access tokens, for an Admin token (Codex P1); creating one stays an owner-session action. */
  "tokens.list": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "tokens.manage",
    input: z.strictObject({}),
    output: ApiTokenListSchema,
  },
  "tokens.revoke": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "tokens.manage",
    input: z.strictObject({ tokenId: z.string().regex(/^tok_[a-z0-9]{20}$/) }),
    output: z.object({ id: z.string().regex(/^tok_[a-z0-9]{20}$/), revoked: z.literal(true) }),
  },
  "tokens.activity": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "tokens.manage",
    input: z.strictObject({
      tokenId: z.string().regex(/^tok_[a-z0-9]{20}$/).optional(),
      before: z.string().regex(/^[0-9]{1,19}$/).optional(),
    }),
    output: z.object({ items: z.array(ExternalActionSchema).max(50), nextBefore: z.string().nullable() }),
  },
  /** Version, effective Studio v2 flags and the operations this server knows (spec 2773 F2). */
  "system.describe": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "system.read",
    input: z.strictObject({}),
    output: SystemDescriptionSchema,
  },
} as const satisfies Record<string, AppOsOperation>;

/** Core operations, then the ones domains add in `public-api/domains` (spec 2773 S7). */
const operations = { ...coreOperations, ...DOMAIN_OPERATIONS };
type Operations = typeof operations;
export type AppOsOperationName = keyof Operations;
// Core and domain entries already validate against AppOsOperation. Intersecting
// the merged table with that record re-instantiates every concrete Zod schema.
export const APP_OS_OPERATIONS = operations;

export type AppOsCallName = { [N in AppOsOperationName]: Operations[N]["kind"] extends "call" ? N : never }[AppOsOperationName];
export type AppOsSubscribeName = Exclude<AppOsOperationName, AppOsCallName>;
export type AppOsInput<N extends AppOsOperationName> = z.input<Operations[N]["input"]>;
export type AppOsOutput<N extends AppOsCallName> = z.output<Operations[N]["output"]>;
export type AppOsEvent<N extends AppOsSubscribeName> = z.output<Operations[N]["event"]>;
export type AppOsSend<N extends AppOsSubscribeName> = Operations[N] extends { send: infer S extends z.ZodType } ? z.input<S> : never;

export function isAppOsOperationName(name: string): name is AppOsOperationName {
  return Object.hasOwn(operations, name);
}

/** The scope one valid request needs. An attach is `terminal.control` unless it asks for exactly `observe`. */
export function requiredAppOsScope(name: AppOsOperationName, input: unknown): AppOsScope {
  if (name === "permissions.request") return PermissionRequestSchema.parse(input).scope;
  if (name !== "terminal.tab.attach") return operations[name].scope;
  const mode = typeof input === "object" && input !== null && "mode" in input ? input.mode : undefined;
  return mode === "observe" ? "terminal.observe" : "terminal.control";
}
