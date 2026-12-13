import { TerminalThemeIdSchema } from "@matrix-os/contracts/terminal-themes";
export * from "#notifications";
export * from "#messaging-origin";
export * from "#preview-pair";
import { MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema } from "#contract-primitives";
import { OwnedMachineDisplayNameSchema } from "#owned-machine";
export * from "#browser-chat-approval";
export {
  LocalComputerBootstrapIdentitySchema, LocalComputerOwnerIdSchema, LocalComputerRuntimeSlotSchema,
  MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema,
} from "#contract-primitives";
export { APP_CAPABILITY_CHANNEL, APP_CAPABILITY_TIMEOUT_MS, MAX_APP_CAPABILITY_BYTES, MAX_APP_BRIDGE_REPLY_BYTES, MAX_APP_RESPONSE_CHUNKS, MAX_APP_DATABASE_REPLY_BYTES, MAX_APP_DATABASE_REQUEST_BYTES, MAX_APP_KV_REQUEST_BYTES, APP_BRIDGE_STORED_VALUE_PREFIX, appRuntimeSlugFromIdentity, appIntegrationReplyBytes, appCapabilityReplyBytes, AppIdentitySchema, AppCapabilityInputSchema, AppCapabilityRequestSchema, AppConnectedServiceSchema, AppCapabilitiesSchema, AppServiceDescriptionSchema, createAppCapabilityClient, settleAppCapabilityClient, appCapabilityFailureReply, AppCapabilityRequestError, APP_CAPABILITY_ERROR_KEY, APP_CAPABILITY_FAILURE_STATUSES } from "#app-capabilities";
export type { AppCapabilityInput, AppCapabilities, AppServiceDescription, AppCapabilityClient, AppCapabilityResult, AppCapabilityFailureStatus } from "#app-capabilities";
export * from "#sites";
export * from "#chat-drive-project";
import { TerminalScrollLineSchema, TerminalScrollStateSchema } from "#terminal-scroll";
export * from "#terminal-scroll";
export * from "#terminal-names";
export * from "#private-preview";
export { APP_GENERATE_CHANNEL, AppGenerateContextSchema, AppGenerateEventSchema, createAppGenerateClient } from "#app-ai";
export { APP_AI_TIMEOUT_MS, APP_AI_CHANNEL, AppAiInputSchema, AppAiRequestSchema, AppAiResultSchema, createAppAiClient } from "#app-ai";
export type { AppAiInput, AppAiRequest, AppAiResult, AppAiRouteSelection, AppAiRoute, AppAiRoutes } from "#app-ai";
export { APP_AI_ROUTES_CHANNEL, AppAiRouteSelectionSchema, AppAiRouteSchema, AppAiRoutesSchema, AppAiRoutesRequestSchema } from "#app-ai";
export * from "#release-alignment";
export * from "#runtime-compatibility";
export * from "#chat-message-wire";
export * from "#chat-event-wire";
export * from "#bots";
export * from "#chat-artifacts";
export * from "#file-preview";
export * from "#project-agent-context";
import { z } from "zod/v4";
import { IsoTimestampSchema, ProviderModelReferenceSchema, SAFE_SLUG } from "#contract-primitives";
import {
  AgentAttachmentSchema,
  AgentAttentionSchema,
  AgentThreadStatusSchema,
  AgentThreadSummarySchema,
  AgentTurnStatusSchema,
  ApprovalDecisionSchema,
  UserInputRequestSchema,
} from "#agent-thread-contracts";
import { SafeClientErrorSchema } from "#safe-client-error";
import {
  SAFE_REFERENCE,
  boundedDisplayText,
  boundedText,
  byteLength,
  prefixedId,
  referenceId,
  safeRelativePath,
  textEncoder,
} from "#legacy-contract-primitives";

export const CODEX_VERIFIED_VERSION = "0.171.0";
export const CODEX_VERIFIED_NPM_PACKAGE = `@openai/codex@${CODEX_VERIFIED_VERSION}`;
/** Keep Codex output in xterm's normal buffer so scrollback remains selectable. */
export const CODEX_TERMINAL_LAUNCH_COMMAND = "codex --no-alt-screen";
export * from "#ai-provider";
export * from "#billing-catalog";
export * from "#ai-provider";
export * from "#billing-public";
export * from "#agent-runtime-config";
export * from "#agent-thread-contracts";
export * from "#canonical-chat";
export * from "#desktop-pairing";
export * from "#canonical-chat-execution-controls";
export * from "#chat-agents";
export * from "#chat-agent-context";
export * from "#chat-agent-recipe";
export * from "#canonical-chat-api";
export * from "#chat-master";
export * from "#chat-branching";
export * from "#memory";
export * from "#chat-defaults";
export * from "#canonical-chat-content";
export * from "#bot-creation-draft";
export * from "#bot-creation-wire";
export {
  CanonicalChatCompatibilityProjectionSchema,
} from "#canonical-chat-compatibility";
export type {
  CanonicalChatCompatibilityProjection,
} from "#canonical-chat-compatibility";
export * from "#canonical-chat-compatibility-public";
export * from "#canonical-chat-provider";
export * from "#canonical-chat-surface";
export * from "#collaboration";
export * from "#collaboration-capabilities";
export * from "#collaborative-app-sharing";
export * from "#collaborative-app-handoff";
export * from "#shared-app-link";
export * from "#collaboration-direct";
export * from "#collaboration-execution";
export * from "#collaboration-peer";
export * from "#collaboration-team-terminal";
export * from "#collaboration-resources";
export * from "#organization-billing";
export * from "#organization-drive";
export * from "#organization-management";
export * from "#team-org";
export * from "#fleet";
export * from "#organization-mcp";
export * from "#core-repo";
export * from "#custom-mcp-policy";
export * from "#hermes-configuration";
export * from "#jev-hermes-route";
export * from "#kernel-result";
export * from "#kernel-conversations";
export * from "#provider-settings";
export * from "#provider-harness-discovery";
export * from "#provider-managed-credit";
export * from "#provider-usage-lines";
export * from "#funded-ai";
export * from "#funded-ai-pricing";
export * from "#jev";
export * from "#jev-inbox";
export * from "#get-started";
export * from "#get-started-arrival";
export * from "#get-started-bot";
export * from "#get-started-bot-names";
export * from "#get-started-recipe-bots";
export * from "#get-started-connect";
export * from "#get-started-wizard";
export * from "#getting-started";
export * from "#github-developer-access";
export * from "#integration-connections";
export * from "#onboarding-widget";
export * from "#onboarding-widget-catalog";
export * from "#onboarding-widget-view";
export * from "#safe-client-error";
export * from "#speech";
export * from "#support-chat-properties";
export * from "#sync";
export * from "#terminal-clipboard";
export * from "#terminal-links";
export { IsoTimestampSchema, ProviderModelReferenceSchema } from "#contract-primitives";

const UNSAFE_ASSISTANT_PREVIEW_TEXT =
  /(postgres(?:ql)?:\/\/|mysql:\/\/|sqlite:|pipedream|twilio|openai|anthropic|constraint|stack trace|zod|issues|\/home\/|\/tmp\/|\/var\/|\/opt\/|\/etc\/|\/root\/|\/Users\/|[A-Za-z]:[\\/]|\.ssh\/|id_rsa|bearer\s+[A-Za-z0-9._-]+|sk-[A-Za-z0-9_-]+|password\s*[=:]|eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}|ghp_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{16}|token|secret|private key|db\.internal|localhost|127\.0\.0\.1)/i;
const UNSAFE_ERROR_TEXT =
  /(postgres|sqlite|mysql|pipedream|twilio|openai|anthropic|constraint|stack trace|zod|issues|\/home\/|\/tmp\/|\/var\/|\.ssh\/|id_rsa|bearer\s+[A-Za-z0-9._-]+|sk-[A-Za-z0-9_-]+)/i;

function hasIpv4AddressInVersionSuffix(value: string): boolean {
  const suffixStart = value.indexOf("-");
  if (suffixStart === -1) return false;
  return /(?:^|[^0-9])(?:\d{1,3}\.){3}\d{1,3}(?:$|[^0-9])/.test(value.slice(suffixStart + 1));
}

function boundedSafeErrorText(maxChars: number, maxBytes = maxChars * 4) {
  return boundedText(maxChars, maxBytes)
    .refine((value) => !UNSAFE_ERROR_TEXT.test(value), { message: "Text is not safe for clients" });
}

export const RuntimeIdSchema = prefixedId("rt_");
export const ProviderIdSchema = z.string().min(1).max(80).regex(SAFE_SLUG, "Invalid provider id");
export const ProjectIdSchema = referenceId(160);
export const TaskIdSchema = prefixedId("task_");
export const ThreadIdSchema = prefixedId("thread_");
export const AgentTurnIdSchema = prefixedId("turn_");
export const EventIdSchema = prefixedId("evt_");
export const ApprovalIdSchema = prefixedId("appr_");
export const RequestIdSchema = prefixedId("req_");
export const CorrelationIdSchema = prefixedId("corr_");
// Canonical Chat still stores terminal bindings as an opaque string. During
// the workspace cutover that string is the stable `workspaceId:tabId` key;
// keep this compatibility validator until Chat's persistence schema moves to
// structured TerminalRef columns.
export const TerminalSessionIdSchema = referenceId(128);
export const TerminalWorkspaceIdSchema = z.string().regex(/^tws_[0-9a-f]{32}$/, "Invalid terminal workspace id");
export const TerminalTabIdSchema = z.string().regex(/^tt_[0-9a-f]{32}$/, "Invalid terminal tab id");
export const ReviewIdSchema = referenceId(128);
export const WorktreeIdSchema = z.string().regex(/^wt_[a-z0-9]{12,40}$/, "Invalid worktree id");
export const CursorSchema = referenceId(160);

export const SHELL_SESSION_ADJECTIVES = [
  "swift", "calm", "bright", "bold", "brave", "clever", "cosmic", "crisp",
  "amber", "azure", "lunar", "solar", "misty", "quiet", "rapid", "shiny",
  "still", "vivid", "warm", "wild", "noble", "lucid", "fresh", "keen",
  "neat", "prime", "spry", "deft", "mellow", "nimble", "sleek", "stark",
] as const;

export const SHELL_SESSION_NOUNS = [
  "falcon", "otter", "cedar", "river", "comet", "harbor", "meadow", "summit",
  "willow", "pine", "lynx", "heron", "maple", "delta", "ember", "quartz",
  "raven", "sparrow", "tide", "vale", "wren", "birch", "cobalt", "drift",
  "fern", "grove", "isle", "moss", "reef", "dune", "fjord", "atlas",
] as const;

export const SHELL_SESSION_CREATE_ATTEMPTS = 10;

function pickShellSessionWord<T>(list: readonly T[]): T {
  return list[Math.floor(Math.random() * list.length)]!;
}

export function createShellSessionName(): string {
  return `${pickShellSessionWord(SHELL_SESSION_ADJECTIVES)}-${pickShellSessionWord(SHELL_SESSION_NOUNS)}`;
}
export const SafeDisplayStringSchema = boundedDisplayText(120, 512);

export const TerminalRefSchema = z.object({
  workspaceId: TerminalWorkspaceIdSchema,
  tabId: TerminalTabIdSchema,
}).strict();
export const TerminalEndedTabRestartSchema = z.strictObject({
  expectedIncarnation: z.string().regex(/^ti_[a-f0-9]{32}$/),
  requestId: z.uuid(),
});
export type TerminalEndedTabRestart = z.infer<typeof TerminalEndedTabRestartSchema>;

export type TerminalRef = z.infer<typeof TerminalRefSchema>;

export const TerminalGridSizeSchema = z.object({
  cols: z.number().int().min(20).max(500),
  rows: z.number().int().min(5).max(200),
}).strict();

export const TerminalTabStatusSchema = z.enum([
  "starting",
  "running",
  "idle",
  "exited",
  "failed",
  "unavailable",
]);

/** Public I/O/cleanup reference. It cannot authenticate a source or restore proof. */
export const TerminalNativeHostRefSchema = z.object({
  path: z.string().max(103).regex(/^\/(?:[A-Za-z0-9_.-]+\/)*matrix-terminal-[a-f0-9]{32}\/io\.sock$/),
  generation: z.string().regex(/^gen_[a-f0-9]{64}$/),
}).strict();
export const TerminalNativeHostStateSchema = TerminalNativeHostRefSchema.extend({
  // A real canonical reservation exists before host dispatch; never replay it.
  dispatchPending: z.literal(true).optional(),
  stopRequested: z.literal(true).optional(),
  // Unit stopped is independent of native exit status, which remains unknown.
  managerStopped: z.literal(true).optional(),
}).strict();
export type TerminalNativeHostRef = z.infer<typeof TerminalNativeHostRefSchema>;

export const TerminalTabUiStatePatchSchema = z.strictObject({
  placement: z.enum(["active", "background"]).optional(),
  lastSeenSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  pinned: z.boolean().optional(),
  themeOverrideId: TerminalThemeIdSchema.nullable().optional(),
  expectedIncarnation: z.string().regex(/^ti_[a-f0-9]{32}$/).optional(),
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
}).refine((patch) => patch.themeOverrideId === undefined || patch.expectedIncarnation !== undefined);
export type TerminalTabUiStatePatch = z.infer<typeof TerminalTabUiStatePatchSchema>;

export const TerminalTabSchema = z.object({
  id: TerminalTabIdSchema,
  workspaceId: TerminalWorkspaceIdSchema,
  name: SafeDisplayStringSchema,
  cwd: z.string()
    .max(4096)
    .refine((value) => !value.startsWith("/") && !value.includes("\0") && !value.includes("\\"), {
      message: "Terminal cwd must be owner-home relative",
    })
    .refine((value) => value === "" || value.split("/").every((part) => part !== "" && part !== "." && part !== ".."), {
      message: "Terminal cwd cannot contain traversal",
    }),
  status: TerminalTabStatusSchema,
  nativeHost: TerminalNativeHostStateSchema.optional(),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  order: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  accessScope: z.enum(["owner", "chat", "legacy"]).optional(),
  agent: z.object({
    providerId: ProviderIdSchema,
    threadId: ThreadIdSchema.optional(),
  }).strict().optional(),
  git: z.object({
    branch: z.string().min(1).max(255),
    dirty: z.boolean(),
  }).strict().optional(),
  uiState: z.object({
    placement: z.enum(["active", "background"]).default("active"),
    lastSeenSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().default(null),
    pinned: z.boolean().optional(),
    themeOverrideId: TerminalThemeIdSchema.optional(),
    layoutName: SafeDisplayStringSchema.optional(),
    legacyTabs: z.array(z.object({
      name: SafeDisplayStringSchema.optional(),
      focused: z.boolean().optional(),
      createdAt: IsoTimestampSchema.optional(),
    }).strict()).max(1_000).optional(),
  }).strict().optional(),
  exitCode: z.number().int().nullable().optional(),
  /** An adopted Herdr terminal's native tab (spec 2772 herdr-import), for grouping inside its space. */
  herdrTab: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), name: SafeDisplayStringSchema.nullable() }).strict().optional(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  /** Stable across restart and different for every new incarnation, even if a tab ID is reused. */
  incarnation: z.string().regex(/^ti_[a-f0-9]{32}$/).optional(),
}).strict();

export type TerminalTab = z.infer<typeof TerminalTabSchema>;

const TerminalWorkspaceBaseSchema = z.object({
  id: TerminalWorkspaceIdSchema,
  canonicalSize: TerminalGridSizeSchema,
  status: z.enum(["maintenance", "starting", "running", "degraded", "stopped"]),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  tabs: z.array(TerminalTabSchema).max(10_000),
});

export const TerminalWorkspaceSchema = z.discriminatedUnion("scope", [
  TerminalWorkspaceBaseSchema.extend({ scope: z.literal("main") }).strict(),
  TerminalWorkspaceBaseSchema.extend({
    scope: z.literal("project"),
    projectId: ProjectIdSchema,
  }).strict(),
  // Herdr import (spec 2772): terminals adopted in place from one of the owner's own Herdr
  // sessions, one workspace per Herdr space. Only clients that ask (`scopes=herdr`) get these.
  TerminalWorkspaceBaseSchema.extend({
    scope: z.literal("herdr"),
    herdrSession: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
    herdrSpace: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), name: SafeDisplayStringSchema.nullable() }).strict(),
  }).strict(),
]).superRefine((workspace, context) => {
  workspace.tabs.forEach((tab, index) => {
    if (tab.workspaceId !== workspace.id) {
      context.addIssue({
        code: "custom",
        path: ["tabs", index, "workspaceId"],
        message: "Terminal tab must belong to its containing workspace",
      });
    }
  });
});

export type TerminalWorkspace = z.infer<typeof TerminalWorkspaceSchema>;
export const SafeAssistantPreviewSourceTextSchema = boundedText(16_000, 64 * 1024)
  .refine((value) => !UNSAFE_ASSISTANT_PREVIEW_TEXT.test(value), { message: "Text is not safe for assistant preview display" });
export const SafeAssistantPreviewTextSchema = boundedText(243, 1024)
  .refine((value) => !UNSAFE_ASSISTANT_PREVIEW_TEXT.test(value), { message: "Text is not safe for assistant preview display" });
export const BoundedTextSchema = (maxChars = 4000, maxBytes = 16 * 1024) => boundedText(maxChars, maxBytes);
// This package is consumed as raw TS source by plain Node (type stripping) on
// customer VPSes. Extracted modules must use package-local import aliases that
// map to exact ".ts" source files: nodenext-style "./module.js" specifiers do
// not resolve and previously caused a fleet-wide gateway startup rollback.
// Keep the plain-Node deployment smoke test green whenever this is extracted.
const UNSAFE_AGENT_PROFILE_TEXT =
  /(postgres(?:ql)?:\/\/|mysql:\/\/|sqlite:|\/home\/|\/tmp\/|\/var\/|\/opt\/|\/etc\/|\/root\/|\/Users\/|[A-Za-z]:[\\/]|\.ssh\/|id_rsa|bearer\s+[A-Za-z0-9._-]+|sk-[A-Za-z0-9_-]+|password\s*[=:]|eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}|ghp_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{16})/i;

function agentProfileDisplayText(maxChars: number, maxBytes: number) {
  return z.string()
    .min(1)
    .max(maxChars)
    .refine((value) => value.trim().length > 0, { message: "Text cannot be blank" })
    .refine((value) => textEncoder.encode(value).byteLength <= maxBytes, {
      message: "Text exceeds byte limit",
    })
    .refine((value) => !UNSAFE_AGENT_PROFILE_TEXT.test(value), {
      message: "Text is not safe for agent profile display",
    });
}

export const AgentProfileSummarySchema = z.object({
  identity: z.object({
    name: agentProfileDisplayText(80, 320).optional(),
    tagline: agentProfileDisplayText(180, 720).optional(),
  }).strict(),
  kernel: z.object({
    model: z.string().min(1).max(80).regex(SAFE_REFERENCE, "Invalid kernel model"),
    modelLabel: agentProfileDisplayText(120, 512),
    effort: z.enum(["low", "medium", "high", "max"]),
  }).strict(),
  credentials: z.object({
    mode: z.enum(["platform", "api_key", "claude_login"]),
  }).strict(),
  soulPreview: agentProfileDisplayText(280, 1_120),
}).strict();

export type AgentProfileSummary = z.infer<typeof AgentProfileSummarySchema>;

export const MatrixComputerAvailabilitySchema = z.enum(["available", "starting", "unavailable"]);
export const MatrixComputerKindSchema = z.enum(["customer", "preview", "owned"]);
export const MatrixComputerLabelSchema = z.enum(["Main Computer", "Preview Computer", "Additional Computer", "Own Computer"]);
export const MatrixComputerVersionLabelSchema = z.preprocess((value) => {
  if (typeof value !== "string" || value.length > 128) return value;
  const legacyChannel = value.match(/^matrix-os-host-(stable|dev|canary|beta)$/)?.[1];
  if (legacyChannel) return legacyChannel;
  const legacyRelease = value.match(/^matrix-os-host-(\d{4}\.\d{2}\.\d{2})(?:$|-)/)?.[1];
  return legacyRelease ? `v${legacyRelease}` : value;
}, z.union([
  z.literal("Version pending"),
  z.enum(["stable", "dev", "canary", "beta"]),
  z.string()
    .max(64)
    .regex(
      /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/,
      "Invalid Matrix computer version label",
    )
    .refine(
      (value) =>
        !UNSAFE_ASSISTANT_PREVIEW_TEXT.test(value) &&
        !/(?:machine|server)[._-]?id/i.test(value) &&
        !hasIpv4AddressInVersionSuffix(value),
      { message: "Matrix computer version label is not safe for display" },
    ),
]));
export const MatrixComputerCapabilityIdSchema = z.string()
  .min(1)
  .max(80)
  .regex(/^[a-z][A-Za-z0-9]{0,79}$/, "Invalid Matrix computer capability id");
export const MatrixComputerSchema = z.object({
  handle: MatrixComputerHandleSchema,
  runtimeSlot: MatrixComputerRuntimeSlotSchema,
  /** Fixed for hosted computers; an owned computer carries its owner-given name (spec 2707 G2). */
  label: z.union([MatrixComputerLabelSchema, OwnedMachineDisplayNameSchema]),
  availability: MatrixComputerAvailabilitySchema,
  kind: MatrixComputerKindSchema,
  hostedRegion: z.enum(["eu-central", "us-east", "us-west"]).optional(),
  versionLabel: MatrixComputerVersionLabelSchema.optional(),
  gatewayPath: z.string().min(6).max(108),
  capabilities: z.array(MatrixComputerCapabilityIdSchema).max(64),
}).strict().superRefine((computer, ctx) => {
  if (computer.kind === "owned" && computer.hostedRegion !== undefined) {
    ctx.addIssue({ code: "custom", message: "Only hosted computers have a hosted region", path: ["hostedRegion"] });
  }
  if (computer.kind !== "owned" && !MatrixComputerLabelSchema.safeParse(computer.label).success) {
    ctx.addIssue({ code: "custom", message: "Only owned computers carry a custom label", path: ["label"] });
  }
  const expectedGatewayPath = computer.runtimeSlot === "primary"
    ? `/vm/${computer.handle}`
    : `/vm/${computer.handle}?runtime=${computer.runtimeSlot}`;
  if (computer.gatewayPath !== expectedGatewayPath) {
    ctx.addIssue({
      code: "custom",
      message: "Gateway path must match the Matrix computer handle and runtime slot",
      path: ["gatewayPath"],
    });
  }
});

export const MatrixComputerListSchema = z.object({
  items: z.array(MatrixComputerSchema).max(20),
  hasMore: z.boolean(),
  limit: z.number().int().min(1).max(20),
  selectedSlot: MatrixComputerRuntimeSlotSchema.nullable(),
}).strict().refine((list) => list.items.length <= list.limit, {
  message: "Items cannot exceed the requested limit",
  path: ["items"],
}).refine((list) => new Set(list.items.map((item) => item.runtimeSlot)).size === list.items.length, {
  message: "Runtime slots must be unique within the computer inventory",
  path: ["items"],
}).refine((list) => list.selectedSlot === null || list.items.some((item) => item.runtimeSlot === list.selectedSlot), {
  message: "Selected slot must be present in the computer inventory",
  path: ["selectedSlot"],
});

export type MatrixComputerHandle = z.infer<typeof MatrixComputerHandleSchema>;
export type MatrixComputerRuntimeSlot = z.infer<typeof MatrixComputerRuntimeSlotSchema>;
export type MatrixComputerAvailability = z.infer<typeof MatrixComputerAvailabilitySchema>;
export type MatrixComputerKind = z.infer<typeof MatrixComputerKindSchema>;
export type MatrixComputerLabel = z.infer<typeof MatrixComputerLabelSchema>;
export type MatrixComputerVersionLabel = z.infer<typeof MatrixComputerVersionLabelSchema>;
export type MatrixComputerCapabilityId = z.infer<typeof MatrixComputerCapabilityIdSchema>;
export type MatrixComputer = z.infer<typeof MatrixComputerSchema>;
export type MatrixComputerList = z.infer<typeof MatrixComputerListSchema>;

export const RuntimeSelectionRequestSchema = z.object({
  slot: MatrixComputerRuntimeSlotSchema,
}).strict();
export const RuntimeSelectionResponseSchema = z.object({
  accessToken: z.string().min(32).max(8192),
  expiresAt: z.number().int().min(1_000_000_000_000).max(Number.MAX_SAFE_INTEGER),
  handle: MatrixComputerHandleSchema,
  slot: MatrixComputerRuntimeSlotSchema,
}).strict();

export type RuntimeSelectionRequest = z.infer<typeof RuntimeSelectionRequestSchema>;
export type RuntimeSelectionResponse = z.infer<typeof RuntimeSelectionResponseSchema>;

export function boundedListSchema<T extends z.ZodType>(itemSchema: T, maxItems: number) {
  return z.object({
    items: z.array(itemSchema).max(maxItems),
    hasMore: z.boolean(),
    nextCursor: CursorSchema.optional(),
    limit: z.number().int().min(1).max(maxItems),
  }).strict();
}

export const RuntimeStatusSchema = z.enum(["available", "degraded", "offline", "unknown"]);
export const RuntimeCapabilityIdSchema = z.enum([
  "codingAgentsRuntimeSummary",
  "codingAgentsDesktopWorkspace",
  "codingAgentsMobileWorkspace",
  "codingAgentsThreadCreate",
  "codingAgentsApprovals",
  "codingAgentsReview",
  "codingAgentsPreview",
  "codingAgentsFiles",
  "codingAgentsSourceControl",
  "codingAgentsNativeMobileTerminal",
  "codingAgentsProjectWorkspace",
  "codingAgentsSameThreadTurns",
  "codingAgentsConversationView",
  "codingAgentsKanbanView",
]);

export const RuntimeTargetSchema = z.object({
  id: RuntimeIdSchema,
  label: SafeDisplayStringSchema,
  status: RuntimeStatusSchema,
  channel: z.string().min(1).max(40).regex(SAFE_SLUG).optional(),
  ownerHandle: z.string().min(1).max(80).regex(SAFE_SLUG).optional(),
}).strict();

export const RuntimeCapabilitySchema = z.object({
  id: RuntimeCapabilityIdSchema,
  enabled: z.boolean(),
  reason: SafeDisplayStringSchema.optional(),
}).strict();

export const RuntimeLimitsSchema = z.object({
  maxPromptBytes: z.number().int().min(1).max(256 * 1024),
  maxAttachmentCount: z.number().int().min(0).max(32),
  maxTerminalInputBytes: z.number().int().min(1).max(256 * 1024),
  maxListItems: z.number().int().min(1).max(200),
}).strict();

export const ProviderKindSchema = z.enum(["claude", "codex", "opencode", "cursor", "pi", "custom"]);
export const ProviderAvailabilitySchema = z.enum([
  "available",
  "setup_required",
  "auth_required",
  "installing",
  "unavailable",
  "unknown",
]);
export const ProviderInstallStatusSchema = z.enum(["installed", "missing", "installing", "failed", "unknown"]);
export const ProviderAuthStatusSchema = z.enum(["authenticated", "missing", "expired", "unknown"]);
export const AgentModeSchema = z.enum(["default", "plan", "review", "full_access"]);
export const ApprovalPolicySchema = z.enum(["untrusted", "on_request", "on_failure", "never"]);
export const SandboxModeSchema = z.enum(["read_only", "workspace_write", "full_access"]);

export const SafeSetupActionSchema = z.discriminatedUnion("kind", [
  z.object({
    id: ProviderIdSchema,
    kind: z.literal("open_settings"),
    label: SafeDisplayStringSchema,
  }).strict(),
  z.object({
    id: ProviderIdSchema,
    kind: z.literal("foreground_terminal"),
    label: SafeDisplayStringSchema,
    command: boundedDisplayText(280, 1024),
  }).strict(),
]);

export type SafeSetupAction = z.infer<typeof SafeSetupActionSchema>;

export const AgentProviderSummarySchema = z.object({
  id: ProviderIdSchema,
  displayName: SafeDisplayStringSchema,
  kind: ProviderKindSchema,
  availability: ProviderAvailabilitySchema,
  installStatus: ProviderInstallStatusSchema,
  authStatus: ProviderAuthStatusSchema,
  supportedModes: z.array(AgentModeSchema).min(1).max(8),
  defaultMode: AgentModeSchema,
  defaultModel: SafeDisplayStringSchema.optional(),
  setupActions: z.array(SafeSetupActionSchema).max(6),
  lastCheckedAt: IsoTimestampSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (!value.supportedModes.includes(value.defaultMode)) {
    ctx.addIssue({ code: "custom", message: "Default mode must be supported", path: ["defaultMode"] });
  }
});

export type AgentProviderSummary = z.infer<typeof AgentProviderSummarySchema>;

export const AgentModelOptionSchema = z.object({
  id: referenceId(80),
  value: z.union([referenceId(160), z.boolean()]),
}).strict();

export type AgentModelOption = z.infer<typeof AgentModelOptionSchema>;

export const CreateAgentThreadRequestSchema = z.object({
  providerId: ProviderIdSchema,
  prompt: boundedText(24_000, 96 * 1024),
  projectId: ProjectIdSchema.optional(),
  taskId: TaskIdSchema.optional(),
  terminalSessionId: TerminalSessionIdSchema.optional(),
  terminalRef: TerminalRefSchema.optional(),
  worktreeId: WorktreeIdSchema.optional(),
  mode: AgentModeSchema.optional(),
  approvalPolicy: ApprovalPolicySchema.optional(),
  sandboxMode: SandboxModeSchema.optional(),
  model: ProviderModelReferenceSchema.optional(),
  modelOptions: z.array(AgentModelOptionSchema).max(32).optional(),
  attachments: z.array(AgentAttachmentSchema).max(8).optional(),
  clientRequestId: RequestIdSchema,
}).strict();

export type CreateAgentThreadRequest = z.infer<typeof CreateAgentThreadRequestSchema>;

export const AdoptAgentThreadRequestSchema = z.object({
  projectId: ProjectIdSchema,
  taskId: TaskIdSchema.optional(),
  clientRequestId: RequestIdSchema,
}).strict();

export type AdoptAgentThreadRequest = z.infer<typeof AdoptAgentThreadRequestSchema>;

export const CreateAgentTurnRequestSchema = z.object({
  message: boundedText(24_000, 96 * 1024),
  attachments: z.array(AgentAttachmentSchema).max(8).optional(),
  model: ProviderModelReferenceSchema.optional(),
  modelOptions: z.array(AgentModelOptionSchema).max(32).optional(),
  approvalPolicy: ApprovalPolicySchema.optional(),
  sandboxMode: SandboxModeSchema.optional(),
  clientRequestId: RequestIdSchema,
}).strict();

export type CreateAgentTurnRequest = z.infer<typeof CreateAgentTurnRequestSchema>;

export const CreateAgentTurnResponseSchema = z.object({
  threadId: ThreadIdSchema,
  turnId: AgentTurnIdSchema,
  status: z.enum(["accepted", "already_accepted"]),
  acceptedAt: IsoTimestampSchema,
}).strict();

export const CreateAgentTurnErrorCodeSchema = z.enum([
  "thread_busy",
  "thread_not_found",
  "turn_unavailable",
]);

export const CreateAgentTurnErrorSchema = SafeClientErrorSchema.extend({
  code: CreateAgentTurnErrorCodeSchema,
}).strict();

export type CreateAgentTurnResponse = z.infer<typeof CreateAgentTurnResponseSchema>;
export type CreateAgentTurnError = z.infer<typeof CreateAgentTurnErrorSchema>;

export const AgentThreadComposerDraftSchema = z.object({
  providerId: ProviderIdSchema.optional(),
  prompt: z.string()
    .max(24_000)
    .refine((value) => byteLength(value) <= 96 * 1024, { message: "Prompt exceeds byte limit" })
    .default(""),
  projectId: ProjectIdSchema.optional(),
  taskId: TaskIdSchema.optional(),
  terminalSessionId: TerminalSessionIdSchema.optional(),
  terminalRef: TerminalRefSchema.optional(),
  worktreeId: WorktreeIdSchema.optional(),
  mode: AgentModeSchema.optional(),
  approvalPolicy: ApprovalPolicySchema.optional(),
  sandboxMode: SandboxModeSchema.optional(),
  attachments: z.array(AgentAttachmentSchema).max(8).optional(),
}).strict();

export type AgentThreadComposerDraft = z.infer<typeof AgentThreadComposerDraftSchema>;

export const AgentThreadComposerIssueCodeSchema = z.enum([
  "thread_create_unavailable",
  "provider_required",
  "provider_unavailable",
  "prompt_required",
  "mode_unsupported",
  "invalid_request",
]);

export const AgentThreadComposerIssueSchema = z.object({
  code: AgentThreadComposerIssueCodeSchema,
  safeMessage: SafeDisplayStringSchema,
}).strict();

export type AgentThreadComposerIssue = z.infer<typeof AgentThreadComposerIssueSchema>;

export type AgentThreadComposerBuildResult =
  | { ok: true; request: CreateAgentThreadRequest }
  | { ok: false; issues: AgentThreadComposerIssue[] };

export const AdoptAgentThreadResponseSchema = z.object({
  thread: AgentThreadSummarySchema,
  status: z.enum(["adopted", "already_adopted"]),
}).strict();

export type AdoptAgentThreadResponse = z.infer<typeof AdoptAgentThreadResponseSchema>;

export const ApprovalDecisionRequestSchema = z.object({
  decision: ApprovalDecisionSchema,
  clientRequestId: RequestIdSchema,
  correlationId: CorrelationIdSchema,
}).strict();

export type ApprovalDecisionRequest = z.infer<typeof ApprovalDecisionRequestSchema>;

const StructuredUserInputAnswersSchema = z.record(
  referenceId(128),
  z.array(boundedText(400, 700)).min(1).max(11),
).refine((answers) => Object.keys(answers).length > 0 && Object.keys(answers).length <= 8, {
  message: "Structured answers must contain between one and eight questions",
});

export const USER_INPUT_ANSWER_BODY_LIMIT_BYTES = 40 * 1024;

export const UserInputAnswerRequestSchema = z.object({
  answer: boundedText(32_000, 32 * 1024),
  structuredAnswers: StructuredUserInputAnswersSchema.optional(),
  clientRequestId: RequestIdSchema,
  correlationId: CorrelationIdSchema,
}).strict().refine(
  (value) => byteLength(JSON.stringify(value)) <= USER_INPUT_ANSWER_BODY_LIMIT_BYTES,
  { message: "Input answer exceeds request byte limit" },
);

export type UserInputAnswerRequest = z.infer<typeof UserInputAnswerRequestSchema>;

export const TerminalStatusSchema = z.enum(["starting", "running", "idle", "exited", "stale", "unavailable"]);

export const TerminalSessionSummarySchema = z.object({
  id: TerminalSessionIdSchema,
  name: SafeDisplayStringSchema,
  status: TerminalStatusSchema,
  attachable: z.boolean(),
  cwdLabel: SafeDisplayStringSchema.optional(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
}).strict();

export type TerminalSessionSummary = z.infer<typeof TerminalSessionSummarySchema>;

/** Legacy session protocol retained while older clients roll forward. */
export const TerminalClientFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("attach"),
    sessionId: TerminalSessionIdSchema,
    fromSeq: z.number().int().min(0).optional(),
    cols: z.number().int().min(20).max(500).optional(),
    rows: z.number().int().min(5).max(200).optional(),
  }).strict(),
  z.object({ type: z.literal("input"), data: z.string().min(1).max(64 * 1024) }).strict(),
  z.object({
    type: z.literal("resize"),
    cols: z.number().int().min(20).max(500),
    rows: z.number().int().min(5).max(200),
  }).strict(),
  z.object({ type: z.literal("detach") }).strict(),
]);

export const TerminalServerFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("attached"),
    sessionId: TerminalSessionIdSchema.optional(),
    session: TerminalSessionIdSchema.optional(),
    state: z.enum(["running", "exited"]).optional(),
    exitCode: z.number().int().nullable().optional(),
    fromSeq: z.number().int().min(0).optional(),
    nextSeq: z.number().int().min(0).optional(),
  }).strict().superRefine((value, ctx) => {
    if (!value.sessionId && !value.session) {
      ctx.addIssue({ code: "custom", message: "Attached frame requires a session identifier", path: ["sessionId"] });
    }
  }),
  z.object({ type: z.literal("output"), seq: z.number().int().min(0).optional(), data: z.string().min(1).max(64 * 1024) }).strict(),
  z.object({ type: z.literal("replay-start"), fromSeq: z.number().int().min(0).optional() }).strict(),
  z.object({ type: z.literal("replay-evicted"), fromSeq: z.number().int().min(0).optional(), nextSeq: z.number().int().min(0) }).strict(),
  z.object({ type: z.literal("replay-gap"), fromSeq: z.number().int().min(0).optional(), nextSeq: z.number().int().min(0) }).strict(),
  z.object({ type: z.literal("replay-end"), nextSeq: z.number().int().min(0).optional(), toSeq: z.number().int().min(0).nullable().optional() }).strict(),
  z.object({ type: z.literal("exit"), exitCode: z.number().int().nullable().optional(), code: z.number().int().nullable().optional() }).strict(),
  z.object({ type: z.literal("error"), code: z.string().min(1).max(80).regex(SAFE_SLUG), message: boundedSafeErrorText(180, 720) }).strict(),
  z.object({ type: z.literal("safe-error"), error: SafeClientErrorSchema }).strict(),
]);

const TerminalBinaryInputSchema = z.string()
  .min(4)
  .max(Math.ceil((64 * 1024) / 3) * 4)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
  .refine((value) => {
    const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
    return (value.length / 4) * 3 - padding <= 64 * 1024;
  });

export const TerminalTabClientFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("scroll-query"), terminalRef: TerminalRefSchema }).strict(),
  z.object({ type: z.literal("scroll-to"), terminalRef: TerminalRefSchema, line: TerminalScrollLineSchema }).strict(),
  z.object({
    type: z.literal("input"),
    terminalRef: TerminalRefSchema,
    data: z.string().min(1).max(64 * 1024),
  }).strict(),
  z.object({
    type: z.literal("binary"),
    terminalRef: TerminalRefSchema,
    dataBase64: TerminalBinaryInputSchema,
  }).strict(),
  z.object({
    type: z.literal("resize"),
    terminalRef: TerminalRefSchema,
    size: TerminalGridSizeSchema,
    mode: z.enum(["hard", "soft"]),
  }).strict(),
  z.object({
    type: z.literal("detach"),
    terminalRef: TerminalRefSchema,
  }).strict(),
  z.object({
    type: z.literal("ping"),
    terminalRef: TerminalRefSchema,
  }).strict(),
  // Credit flow control (spec 2772 P7): the viewer's cumulative consumed offset
  // for one attachment and generation. Never reaches the terminal's input.
  z.object({
    type: z.literal("credit"),
    terminalRef: TerminalRefSchema,
    attachment: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
    generation: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    consumed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  }).strict(),
]);

/** What a credit-v1 attach offers the viewer (spec 2772 P7). */
export const TerminalCreditOfferSchema = z.object({
  attachment: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  window: z.number().int().min(1).max(64 * 1024 * 1024),
  bufferBytes: z.number().int().min(0).max(64 * 1024 * 1024),
  repaintAfterBytes: z.number().int().min(0).max(1024 * 1024 * 1024),
}).strict();
export type TerminalCreditOffer = z.infer<typeof TerminalCreditOfferSchema>;

const TerminalServerEventBaseSchema = z.object({
  terminalRef: TerminalRefSchema,
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

export const TerminalInputCapabilitySchema = z.enum(["binary-input-v1", "native-scroll-v1", "credit-v1"]);
export type TerminalInputCapability = z.infer<typeof TerminalInputCapabilitySchema>;

export const TerminalTabServerFrameSchema = z.discriminatedUnion("type", [
  TerminalServerEventBaseSchema.extend({ type: z.literal("scroll-state"), state: TerminalScrollStateSchema.nullable() }).strict(),
  TerminalServerEventBaseSchema.extend({
    type: z.literal("attached"),
    canonicalSize: TerminalGridSizeSchema,
    nextSeq: z.number().int().min(0),
    capabilities: z.array(TerminalInputCapabilitySchema).max(8).optional(),
    /** Present with the `credit-v1` capability. */
    credit: TerminalCreditOfferSchema.optional(),
    ownership: z.enum(["writer", "observer"]).optional(),
    leaseEpoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  }).strict(),
  TerminalServerEventBaseSchema.extend({
    type: z.literal("snapshot"),
    canonicalSize: TerminalGridSizeSchema,
    // Advances only when the snapshot intentionally replaces the rendered
    // presentation; routine checkpoints preserve the current value.
    presentationRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    seq: z.number().int().min(0),
    ansi: z.string().max(5 * 1024 * 1024),
    viewport: z.object({
      top: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      rows: z.number().int().min(1).max(200),
    }).strict(),
  }).strict(),
  TerminalServerEventBaseSchema.extend({
    type: z.literal("output"),
    seq: z.number().int().min(0),
    data: z.string().min(1).max(64 * 1024),
    /** credit-v1: cumulative UTF-8 bytes delivered in this generation, through this frame. Ack it once written. */
    end: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  }).strict(),
  // credit-v1: the viewer fell behind; an authoritative screen (replay-start,
  // snapshot, replay-end) follows. Acks for earlier generations no longer count.
  TerminalServerEventBaseSchema.extend({
    type: z.literal("resync"),
    generation: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    reason: z.enum(["behind", "history-unavailable"]),
  }).strict(),
  TerminalServerEventBaseSchema.extend({
    type: z.literal("replay-start"),
    fromSeq: z.number().int().min(0),
  }).strict(),
  TerminalServerEventBaseSchema.extend({
    type: z.literal("replay-evicted"),
    fromSeq: z.number().int().min(0),
    nextSeq: z.number().int().min(0),
  }).strict(),
  TerminalServerEventBaseSchema.extend({
    type: z.literal("replay-gap"),
    fromSeq: z.number().int().min(0),
    nextSeq: z.number().int().min(0),
  }).strict(),
  TerminalServerEventBaseSchema.extend({
    type: z.literal("replay-end"),
    nextSeq: z.number().int().min(0),
    toSeq: z.number().int().min(0).nullable().optional(),
  }).strict(),
  TerminalServerEventBaseSchema.extend({
    type: z.literal("canonical-size"),
    canonicalSize: TerminalGridSizeSchema,
  }).strict(),
  TerminalServerEventBaseSchema.extend({
    type: z.literal("pong"),
  }).strict(),
  z.object({
    type: z.literal("lease-revoked"),
    terminalRef: TerminalRefSchema,
    epoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).nullable(),
  }).strict(),
  TerminalServerEventBaseSchema.extend({
    type: z.literal("exit"),
    exitCode: z.number().int().nullable(),
  }).strict(),
  z.object({
    type: z.literal("error"),
    terminalRef: TerminalRefSchema.optional(),
    code: z.string().min(1).max(80).regex(SAFE_SLUG),
    message: boundedSafeErrorText(180, 720),
  }).strict(),
  z.object({
    type: z.literal("safe-error"),
    terminalRef: TerminalRefSchema.optional(),
    error: SafeClientErrorSchema,
  }).strict(),
]);

export const BoundedAggregateCountSchema = z.number().int().min(0).max(1_000_000);

export const ProjectSummarySchema = z.object({
  id: ProjectIdSchema,
  label: SafeDisplayStringSchema,
  status: z.enum(["available", "missing", "stale", "unknown"]).default("unknown"),
  taskCount: BoundedAggregateCountSchema,
  threadCount: BoundedAggregateCountSchema,
  attentionCount: BoundedAggregateCountSchema,
  updatedAt: IsoTimestampSchema.optional(),
}).strict();

export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

const CodingAgentProjectSlugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
export const CodingAgentProjectCreateRequestSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("scratch"),
    name: SafeDisplayStringSchema,
    slug: CodingAgentProjectSlugSchema.optional(),
    clientRequestId: RequestIdSchema,
  }).strict(),
  z.object({
    mode: z.literal("github"),
    repositoryUrl: z.string().trim().min(1).max(512),
    slug: CodingAgentProjectSlugSchema.optional(),
    clientRequestId: RequestIdSchema,
  }).strict(),
]);
export const CodingAgentProjectCreateResponseSchema = z.object({
  project: ProjectSummarySchema,
  existing: z.boolean(),
}).strict();
export type CodingAgentProjectCreateRequest = z.infer<typeof CodingAgentProjectCreateRequestSchema>;
export type CodingAgentProjectCreateResponse = z.infer<typeof CodingAgentProjectCreateResponseSchema>;

export const CanonicalTaskStatusSchema = z.enum([
  "todo",
  "running",
  "waiting",
  "blocked",
  "complete",
  "archived",
]);
export const CanonicalTaskPrioritySchema = z.enum(["low", "normal", "high", "urgent"]);

export const TaskAgentSummarySchema = z.object({
  id: TaskIdSchema,
  projectId: ProjectIdSchema,
  title: SafeDisplayStringSchema,
  status: CanonicalTaskStatusSchema,
  priority: CanonicalTaskPrioritySchema,
  order: z.number().int().min(0).max(1_000_000),
  threadCount: BoundedAggregateCountSchema,
  activeThreadCount: BoundedAggregateCountSchema,
  attentionCount: BoundedAggregateCountSchema,
  latestThreadAt: IsoTimestampSchema.optional(),
  revision: z.number().int().min(0).max(1_000_000_000).optional(),
}).strict();

export type TaskAgentSummary = z.infer<typeof TaskAgentSummarySchema>;

const ProjectTaskSummaryListSchema = boundedListSchema(TaskAgentSummarySchema, 100);
const ProjectThreadSummaryListSchema = boundedListSchema(AgentThreadSummarySchema, 100);

export const ProjectAgentWorkspaceSchema = z.object({
  project: ProjectSummarySchema,
  tasks: ProjectTaskSummaryListSchema,
  projectThreads: ProjectThreadSummaryListSchema,
  taskThreads: ProjectThreadSummaryListSchema,
  updatedAt: IsoTimestampSchema,
}).strict().superRefine((workspace, ctx) => {
  for (const [index, task] of workspace.tasks.items.entries()) {
    if (task.projectId !== workspace.project.id) {
      ctx.addIssue({ code: "custom", message: "Task project does not match workspace", path: ["tasks", "items", index, "projectId"] });
    }
  }
  for (const [index, thread] of workspace.projectThreads.items.entries()) {
    if (thread.projectId !== workspace.project.id || thread.taskId !== undefined) {
      ctx.addIssue({ code: "custom", message: "Project thread relation is invalid", path: ["projectThreads", "items", index] });
    }
  }
  for (const [index, thread] of workspace.taskThreads.items.entries()) {
    if (thread.projectId !== workspace.project.id || thread.taskId === undefined) {
      ctx.addIssue({ code: "custom", message: "Task thread relation is invalid", path: ["taskThreads", "items", index] });
    }
  }
});

export type ProjectAgentWorkspace = z.infer<typeof ProjectAgentWorkspaceSchema>;

const AgentThreadListLimitSchema = z.number().int().min(1).max(100).default(50);

export const AgentThreadListFilterSchema = z.discriminatedUnion("scope", [
  z.object({
    scope: z.literal("project"),
    projectId: ProjectIdSchema,
    taskId: TaskIdSchema.optional(),
    cursor: CursorSchema.optional(),
    limit: AgentThreadListLimitSchema,
  }).strict(),
  z.object({
    scope: z.literal("legacy_unassigned"),
    cursor: CursorSchema.optional(),
    limit: AgentThreadListLimitSchema,
  }).strict(),
]);

export type AgentThreadListFilter = z.infer<typeof AgentThreadListFilterSchema>;

export const PreviewSessionSummarySchema = z.object({
  id: referenceId(128),
  projectId: ProjectIdSchema.optional(),
  label: SafeDisplayStringSchema,
  status: z.enum(["starting", "running", "failed", "stopped", "unknown"]),
  origin: z.string().url().max(2048).optional(),
  updatedAt: IsoTimestampSchema.optional(),
}).strict();

export type PreviewSessionSummary = z.infer<typeof PreviewSessionSummarySchema>;

export const ActivityEventSummarySchema = z.object({
  id: EventIdSchema,
  kind: z.enum(["thread", "terminal", "provider", "runtime", "review", "preview"]),
  label: SafeDisplayStringSchema,
  occurredAt: IsoTimestampSchema,
}).strict();

export const RuntimeSummarySchema = z.object({
  runtime: RuntimeTargetSchema,
  capabilities: z.array(RuntimeCapabilitySchema).max(32),
  providers: z.array(AgentProviderSummarySchema).max(20),
  projects: boundedListSchema(ProjectSummarySchema, 50),
  activeThreads: boundedListSchema(AgentThreadSummarySchema, 50),
  attentionThreads: boundedListSchema(AgentThreadSummarySchema, 50).default({
    items: [],
    hasMore: false,
    limit: 20,
  }),
  /** Recently completed or aborted runs, newest first; empty from older gateways. */
  recentThreads: boundedListSchema(AgentThreadSummarySchema, 20).default({
    items: [],
    hasMore: false,
    limit: 10,
  }),
  terminalWorkspaces: boundedListSchema(TerminalWorkspaceSchema, 100).default({
    items: [],
    hasMore: false,
    limit: 100,
  }),
  /** Compatibility projection for clients that have not migrated to workspace/tab refs yet. */
  terminalSessions: boundedListSchema(TerminalSessionSummarySchema, 50).default({
    items: [],
    hasMore: false,
    limit: 50,
  }),
  previewSessions: boundedListSchema(PreviewSessionSummarySchema, 50).default({
    items: [],
    hasMore: false,
    limit: 50,
  }),
  recentActivity: boundedListSchema(ActivityEventSummarySchema, 100),
  limits: RuntimeLimitsSchema,
  serverTime: IsoTimestampSchema,
}).strict();

export type RuntimeSummary = z.infer<typeof RuntimeSummarySchema>;

function runtimeCapabilityEnabled(summary: RuntimeSummary, id: z.infer<typeof RuntimeCapabilityIdSchema>): boolean {
  return summary.capabilities.some((capability) => capability.id === id && capability.enabled);
}

export function providerReady(provider: AgentProviderSummary): boolean {
  return provider.availability === "available" &&
    provider.installStatus === "installed" &&
    provider.authStatus === "authenticated";
}

/** Operational admission for a user-initiated run, not a claim of remote authentication. */
export function providerAttemptable(provider: AgentProviderSummary): boolean {
  return provider.availability === "available" &&
    provider.installStatus === "installed" &&
    (provider.authStatus === "authenticated" ||
      (provider.kind === "codex" && provider.authStatus === "unknown"));
}

export function defaultSandboxModeForProvider(
  provider: AgentProviderSummary | undefined,
): z.infer<typeof SandboxModeSchema> {
  return provider?.kind === "pi" ? "read_only" : "workspace_write";
}

function defaultComposerProvider(summary: RuntimeSummary): AgentProviderSummary | undefined {
  return summary.providers.find(providerAttemptable) ?? summary.providers[0];
}

function composerIssue(code: z.infer<typeof AgentThreadComposerIssueCodeSchema>, safeMessage: string): AgentThreadComposerIssue {
  return AgentThreadComposerIssueSchema.parse({ code, safeMessage });
}

export function defaultAgentThreadComposerDraft(summaryInput: RuntimeSummary): AgentThreadComposerDraft {
  const summary = RuntimeSummarySchema.parse(summaryInput);
  const provider = defaultComposerProvider(summary);
  return AgentThreadComposerDraftSchema.parse({
    providerId: provider?.id,
    prompt: "",
    mode: provider?.defaultMode ?? "default",
    approvalPolicy: "on_request",
    sandboxMode: defaultSandboxModeForProvider(provider),
  });
}

export function buildCreateAgentThreadRequestFromComposer(input: {
  draft: unknown;
  summary: RuntimeSummary;
  clientRequestId: string;
}): AgentThreadComposerBuildResult {
  const summary = RuntimeSummarySchema.parse(input.summary);
  const draftResult = AgentThreadComposerDraftSchema.safeParse(input.draft);
  const clientRequestId = RequestIdSchema.safeParse(input.clientRequestId);
  if (!draftResult.success || !clientRequestId.success) {
    return {
      ok: false,
      issues: [composerIssue("invalid_request", "Agent run could not be started. Check the inputs and try again.")],
    };
  }

  const draft = draftResult.data;
  const providerId = draft.providerId ?? defaultComposerProvider(summary)?.id;
  const provider = providerId
    ? summary.providers.find((candidate) => candidate.id === providerId)
    : undefined;
  const mode = draft.mode ?? provider?.defaultMode ?? "default";
  const issues: AgentThreadComposerIssue[] = [];

  if (!runtimeCapabilityEnabled(summary, "codingAgentsThreadCreate")) {
    issues.push(composerIssue("thread_create_unavailable", "Agent runs are not available on this runtime yet."));
  }
  if (draft.prompt.trim().length === 0) {
    issues.push(composerIssue("prompt_required", "Enter a prompt before starting an agent run."));
  }
  if (!providerId) {
    issues.push(composerIssue("provider_required", "Choose an agent provider before starting a run."));
  } else if (!provider || !providerAttemptable(provider)) {
    issues.push(composerIssue("provider_unavailable", "Selected provider is not ready. Choose another provider or finish setup."));
  }
  if (provider && !provider.supportedModes.includes(mode)) {
    issues.push(composerIssue("mode_unsupported", "Selected mode is not supported by this provider."));
  }
  if (issues.length > 0) {
    return { ok: false, issues };
  }

  const request = CreateAgentThreadRequestSchema.safeParse({
    providerId,
    prompt: draft.prompt,
    projectId: draft.projectId,
    taskId: draft.taskId,
    terminalSessionId: draft.terminalSessionId,
    terminalRef: draft.terminalRef,
    worktreeId: draft.worktreeId,
    mode,
    approvalPolicy: draft.approvalPolicy ?? "on_request",
    // Pi's direct CLI adapter can currently enforce only read_only. Normalize
    // stale drafts here as the final cross-shell guard after a provider switch.
    sandboxMode: provider?.kind === "pi"
      ? defaultSandboxModeForProvider(provider)
      : draft.sandboxMode ?? defaultSandboxModeForProvider(provider),
    attachments: draft.attachments,
    clientRequestId: clientRequestId.data,
  });
  if (!request.success) {
    return {
      ok: false,
      issues: [composerIssue("invalid_request", "Agent run could not be started. Check the inputs and try again.")],
    };
  }
  return { ok: true, request: request.data };
}

export const FilePathSchema = safeRelativePath();
export { FileLeafNameSchema } from "#legacy-contract-primitives";
export const FileMetadataSchema = z.object({
  path: FilePathSchema,
  kind: z.enum(["file", "directory", "symlink", "unknown"]),
  sizeBytes: z.number().int().min(0).max(100 * 1024 * 1024).optional(),
  etag: referenceId(160).optional(),
  updatedAt: IsoTimestampSchema.optional(),
}).strict();
export type FileMetadata = z.infer<typeof FileMetadataSchema>;
const FileProjectSlugSchema = ProjectIdSchema.refine((value) => /^[a-z0-9][a-z0-9-]{0,62}$/.test(value), {
  message: "Invalid project slug",
});
export const FileReadRequestSchema = z.object({
  projectId: FileProjectSlugSchema,
  worktreeId: WorktreeIdSchema.optional(),
  path: FilePathSchema,
}).strict();
export const FileReadResponseSchema = z.object({
  metadata: FileMetadataSchema.extend({
    kind: z.literal("file"),
    sizeBytes: z.number().int().min(0).max(100 * 1024 * 1024),
    etag: referenceId(160),
    updatedAt: IsoTimestampSchema,
  }),
  content: z.string()
    .max(65_536)
    .refine((value) => byteLength(value) <= 65_536, { message: "File content exceeds byte limit" }),
  encoding: z.literal("utf8"),
  truncated: z.boolean(),
  limitBytes: z.number().int().min(1).max(65_536),
}).strict();
export type FileReadRequest = z.infer<typeof FileReadRequestSchema>;
export type FileReadResponse = z.infer<typeof FileReadResponseSchema>;

const FileListLimitSchema = z.coerce.number().int().min(1).max(100).default(50);
export const FileBrowseCursorSchema = z.string()
  .regex(/^filecur_[0-9a-f]{1,32}_(?:[0-9a-f]{2}){1,255}$/);

export const FileBrowseRequestSchema = z.object({
  projectId: FileProjectSlugSchema,
  worktreeId: WorktreeIdSchema.optional(),
  path: FilePathSchema.optional(),
  cursor: FileBrowseCursorSchema.optional(),
  limit: FileListLimitSchema,
}).strict();
const FileBrowseEntriesSchema = z.object({
  items: z.array(FileMetadataSchema).max(100),
  hasMore: z.boolean(),
  nextCursor: FileBrowseCursorSchema.optional(),
  limit: z.number().int().min(1).max(100),
}).strict();
export const FileBrowseResponseSchema = z.object({
  directory: FileMetadataSchema.extend({
    kind: z.literal("directory"),
    path: FilePathSchema.optional(),
  }),
  entries: FileBrowseEntriesSchema,
}).strict();
export type FileBrowseRequest = z.infer<typeof FileBrowseRequestSchema>;
export type FileBrowseResponse = z.infer<typeof FileBrowseResponseSchema>;

export const FileSearchRequestSchema = z.object({
  projectId: FileProjectSlugSchema,
  worktreeId: WorktreeIdSchema.optional(),
  path: FilePathSchema.optional(),
  query: boundedText(80, 256),
  limit: FileListLimitSchema,
}).strict();
export const FileSearchResponseSchema = z.object({
  matches: boundedListSchema(FileMetadataSchema, 100),
}).strict();
export type FileSearchRequest = z.infer<typeof FileSearchRequestSchema>;
export type FileSearchResponse = z.infer<typeof FileSearchResponseSchema>;

const FileContentSchema = z.string()
  .max(65_536)
  .refine((value) => byteLength(value) <= 65_536, { message: "File content exceeds byte limit" });

export const FileWriteRequestSchema = z.object({
  projectId: ProjectIdSchema.refine((value) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value), {
    message: "Invalid project id",
  }),
  worktreeId: WorktreeIdSchema,
  path: FilePathSchema,
  content: FileContentSchema,
  encoding: z.literal("utf8"),
  baseEtag: referenceId(160).nullable(),
  clientRequestId: RequestIdSchema,
}).strict();
export const FileWriteResponseSchema = z.object({
  metadata: FileMetadataSchema.extend({
    kind: z.literal("file"),
    sizeBytes: z.number().int().min(0).max(65_536),
    etag: referenceId(160),
    updatedAt: IsoTimestampSchema,
  }),
  encoding: z.literal("utf8"),
  writtenBytes: z.number().int().min(0).max(65_536),
}).strict();
export type FileWriteRequest = z.infer<typeof FileWriteRequestSchema>;
export type FileWriteResponse = z.infer<typeof FileWriteResponseSchema>;

const SourceControlCommitShaSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i, "Invalid commit sha");
const SourceControlCommitMessageSchema = z.string()
  .min(1)
  .max(4096)
  .refine((value) => value.trim().length > 0, { message: "Commit message is required" })
  .refine((value) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value), {
    message: "Commit message contains unsupported characters",
  });
const SourceControlBranchSchema = z.string()
  .min(1)
  .max(1024)
  .refine((value) => value === "detached" || (
    !value.startsWith("/") &&
    !value.endsWith("/") &&
    !value.includes("//") &&
    !value.includes("..") &&
    !value.includes("@{") &&
    !value.endsWith(".lock") &&
    !/[~^:?*[\]\\\s\u0000-\u001F\u007F]/.test(value)
  ), { message: "Invalid branch name" });
const SourceControlPullRequestTitleSchema = z.string()
  .min(1)
  .max(256)
  .refine((value) => value.trim().length > 0, { message: "Pull request title is required" })
  .refine((value) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value), {
    message: "Pull request title contains unsupported characters",
  });
const SourceControlPullRequestBodySchema = z.string()
  .max(16_384)
  .refine((value) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value), {
    message: "Pull request body contains unsupported characters",
  });
const GitHubPullRequestUrlSchema = z.string()
  .url()
  .max(512)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:"
        && url.hostname === "github.com"
        && /^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*\/?$/.test(url.pathname);
    } catch (_err: unknown) {
      return false;
    }
  }, { message: "Invalid pull request URL" });

export const SourceControlPrepareCommitRequestSchema = z.object({
  projectId: ProjectIdSchema.refine((value) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value), {
    message: "Invalid project id",
  }),
  worktreeId: WorktreeIdSchema,
  message: SourceControlCommitMessageSchema,
  paths: z.array(FilePathSchema).min(1).max(100).optional(),
  clientRequestId: RequestIdSchema,
}).strict();

export const SourceControlPrepareCommitResponseSchema = z.object({
  status: z.literal("committed"),
  commitSha: SourceControlCommitShaSchema,
  branch: SourceControlBranchSchema,
  changedFileCount: z.number().int().min(1).max(1000),
  safeMessage: SafeDisplayStringSchema,
}).strict();

export const SourceControlCreatePullRequestRequestSchema = z.object({
  projectId: ProjectIdSchema.refine((value) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value), {
    message: "Invalid project id",
  }),
  worktreeId: WorktreeIdSchema,
  title: SourceControlPullRequestTitleSchema,
  body: SourceControlPullRequestBodySchema.optional(),
  baseBranch: SourceControlBranchSchema.optional(),
  draft: z.boolean().optional(),
  clientRequestId: RequestIdSchema,
}).strict();

export const SourceControlCreatePullRequestResponseSchema = z.object({
  status: z.enum(["created", "existing"]),
  number: z.number().int().min(1).max(1_000_000_000),
  url: GitHubPullRequestUrlSchema,
  headBranch: SourceControlBranchSchema,
  baseBranch: SourceControlBranchSchema,
  safeMessage: SafeDisplayStringSchema,
}).strict();

export type SourceControlPrepareCommitRequest = z.infer<typeof SourceControlPrepareCommitRequestSchema>;
export type SourceControlPrepareCommitResponse = z.infer<typeof SourceControlPrepareCommitResponseSchema>;
export type SourceControlCreatePullRequestRequest = z.infer<typeof SourceControlCreatePullRequestRequestSchema>;
export type SourceControlCreatePullRequestResponse = z.infer<typeof SourceControlCreatePullRequestResponseSchema>;

export const ReviewFileDiffSchema = z.object({
  path: FilePathSchema,
  status: z.enum(["added", "modified", "deleted", "renamed", "binary"]),
  additions: z.number().int().min(0).max(1_000_000),
  deletions: z.number().int().min(0).max(1_000_000),
  partial: z.boolean(),
}).strict();

const ReviewDiffLineNumberSchema = z.number().int().min(1).max(1_000_000);
const ReviewDiffLineContentSchema = z.string()
  .max(1_000)
  .refine((value) => byteLength(value) <= 4_000, { message: "Diff line exceeds byte limit" });

export const ReviewDiffLineSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("context"),
    oldLine: ReviewDiffLineNumberSchema,
    newLine: ReviewDiffLineNumberSchema,
    content: ReviewDiffLineContentSchema,
  }).strict(),
  z.object({
    kind: z.literal("add"),
    newLine: ReviewDiffLineNumberSchema,
    content: ReviewDiffLineContentSchema,
  }).strict(),
  z.object({
    kind: z.literal("remove"),
    oldLine: ReviewDiffLineNumberSchema,
    content: ReviewDiffLineContentSchema,
  }).strict(),
]);

export const ReviewDiffHunkSchema = z.object({
  id: referenceId(128),
  oldStart: z.number().int().min(0).max(1_000_000),
  oldLines: z.number().int().min(0).max(1_000_000),
  newStart: z.number().int().min(0).max(1_000_000),
  newLines: z.number().int().min(0).max(1_000_000),
  heading: SafeDisplayStringSchema.optional(),
  partial: z.boolean(),
  lines: z.array(ReviewDiffLineSchema).max(120).optional(),
}).strict();

export const ReviewFindingSummarySchema = z.object({
  id: referenceId(128),
  severity: z.enum(["high", "medium", "low"]),
  line: z.number().int().min(1).max(1_000_000),
  summary: SafeDisplayStringSchema,
}).strict();

export const ReviewSnapshotFileSchema = ReviewFileDiffSchema.extend({
  hunks: z.array(ReviewDiffHunkSchema).max(100),
  findings: z.array(ReviewFindingSummarySchema).max(100).optional(),
}).strict();

export const ReviewSummarySchema = z.object({
  id: ReviewIdSchema,
  projectId: ProjectIdSchema,
  worktreeId: WorktreeIdSchema,
  status: z.enum([
    "queued",
    "reviewing",
    "implementing",
    "verifying",
    "converged",
    "stalled",
    "failed",
    "failed_parse",
    "stopped",
    "approved",
  ]),
  pullRequestNumber: z.number().int().min(1).max(10_000_000),
  round: z.number().int().min(0).max(100),
  maxRounds: z.number().int().min(1).max(100),
  reviewer: ProviderIdSchema,
  implementer: ProviderIdSchema,
  findings: z.object({
    total: z.number().int().min(0).max(1_000_000),
    high: z.number().int().min(0).max(1_000_000),
    medium: z.number().int().min(0).max(1_000_000),
    low: z.number().int().min(0).max(1_000_000),
  }).strict().optional(),
  safeStatus: SafeDisplayStringSchema.optional(),
  updatedAt: IsoTimestampSchema,
}).strict();

export type ReviewSummary = z.infer<typeof ReviewSummarySchema>;

export const ReviewSnapshotSchema = z.object({
  review: ReviewSummarySchema,
  files: boundedListSchema(ReviewSnapshotFileSchema, 100),
  partial: z.boolean(),
  safeNotice: SafeDisplayStringSchema.optional(),
  updatedAt: IsoTimestampSchema,
}).strict();

export type ReviewSnapshot = z.infer<typeof ReviewSnapshotSchema>;

export {
  DEFAULT_OS_VIEW_DESKTOP_APP_PATHS,
  OS_VIEW_DESKTOP_GRID,
  LegacyDesktopImportSchema,
  OS_VIEW_DESTINATION_PATHS,
  OS_VIEW_CREATE_APP_APPEARANCE,
  OS_VIEW_FIXED_APP_APPEARANCES,
  OS_VIEW_LABELS,
  OS_VIEW_MODES,
  OS_VIEW_PLACEABLE_BUILTIN_APPS,
  isOsViewDestinationPath,
  canonicalOsViewCatalogPath,
  clampOsViewContextMenuPoint,
  findOpenOsViewDesktopSlot,
  restoreTidiedOsViewDesktopIcons,
  snapOsViewDesktopIcon,
  tidyOsViewDesktopIcons,
  tidyShownOsViewDesktopIcons,
  fitOsViewDesktopIconsToViewport,
  legacyDesktopImportFromConfig,
  normalizeOsViewMode,
  osViewFixedAppAppearanceForPath,
  isOsViewFixedAppPath,
  osViewBundledIconUrlForPath,
  osViewUsesBundledArtworkForLegacyIcon,
  osViewIconUrlForApp,
  normalizeOsViewDesktopAppPath,
  normalizeOsViewDesktopIcons,
  createDefaultOsViewDocument,
  createDefaultOsViewDesktopIcons,
  mergeOsViewStatePatch,
  rebaseOsViewStatePatch,
  OsViewAppStateSchema,
  OsViewCanvasTransformSchema,
  OsViewDesktopIconSchema,
  OsViewDocumentSchema,
  OsViewMutationIdSchema,
  OsViewStatePatchSchema,
  OsViewStateResponseSchema,
  OsViewWindowGeometrySchema,
  PatchOsViewStateRequestSchema,
} from "#os-view";
export type {
  LegacyDesktopImport,
  OsViewAppState,
  OsViewCanvasTransform,
  OsViewDesktopIcon,
  OsViewDocument,
  OsViewFixedAppIcon,
  OsViewFixedAppId,
  OsViewMode,
  OsViewCatalogPathRecord,
  OsViewDesktopBounds,
  OsViewDesktopAddResult,
  OsViewStatePatch,
  OsViewStateResponse,
  OsViewWindowGeometry,
  PatchOsViewStateRequest,
} from "#os-view";

export { resolveChatMessageLink, resolveChatAppReference } from "#chat-links";
export * from "#messaging-settings";
export * from "#messaging-v2";
export { ShareSnapshotSchema, ShareTokenSchema, shareHtml, isPublicShareLink, type ShareSnapshot } from "#chat-sharing";
export * from "#terminal-keyboard";

export * from "#file-download";
export * from "#desktop-extras";
export * from "#files-api";
export { defaultFilesExclusions } from "./files-root-policy.js";
export * from "#file-jobs";
export * from "#settings-deep-link";
export * from "#routed-browser";
export * from "#desktop-events";

export * from "#custom-mcp-availability";

export { normalizeTerminalSnapshot } from "#terminal-snapshot";
export { chatSubagentPresentation, projectChatSubagent, ChatSubagentSchema, type ChatSubagent } from "#chat-subagent";

export { ImportedChatAssetRefSchema, importedChatAssetContentPath, type ImportedChatAssetRef } from "#canonical-chat-import-parts";
export { AiCreditHistoryQuerySchema, AiCreditHistoryEntrySchema, AiCreditHistoryResponseSchema, type AiCreditHistoryEntry, type AiCreditHistoryResponse } from "#ai-credit-history";

export * from "#provider-workflows";
export * from '#chatgpt-plan-peer';
export * from '#chatgpt-plan-poll-delivery';
export * from '#inference-response-limits';
export * from '#chatgpt-plan-wire';
export * from '#matrix-anthropic-connection';

export * from "#chat-navigation";

export * from "#remote-browser";
export * from "#shared-browser";
export * from "#browser-agent-tabs";
export { createBrowserGrantUndoTracker, reconcileBrowserGrantObservation, browserPermissionChoices, browserPermissionRequest, browserPermissionOutcome, browserPermissionErrorKind, type BrowserPermissionChoice } from "#browser-permission-presentation";
export * from "#funded-host-activation";
export * from "#routine-action";
export * from "#routine-full-access";
export * from "#routine-full-access-view";

export * from "#routine-chat-origin";
export * from "#routine-origin-proof";

export * from "#runtime-substrate";
export * from "#hostd-api";

export * from "#project-setup";
export * from "#service-worker-retirement";

export * from '#managed-google-route';
export * from '#managed-google-route-control';
export * from '#google-qualified-funded';
export * from '#google-qualified-authorization';
export * from '#gmail-consent-revocation';
export * from '#pilot-cohort';
export * from "#native-mobile-target";

export * from "#matrix-openai-connection";
export * from "#owned-machine";

export * from "#bot-creation-draft";
export * from "#bot-creation-wire";
