import {
  NotificationDeviceIdSchema, NotificationDevicePatchSchema, NotificationDeviceSchema, NotificationPreferencesSchema,
  NotificationPreferencesWriteResultSchema, NotificationTestResultSchema,
} from "@matrix-os/contracts/notifications";
import { DesktopPreviewSummarySchema } from "./preview-pair";
import { DesktopDevRunSummarySchema } from "./dev-run-label";
import { DetectedGhosttyThemesSchema } from "./terminal-first-run-look";
// Single source of truth for the renderer ↔ trusted-core IPC contract
// (specs/094-electron-macos-shell/contracts/ipc-contract.md). Both main and
// preload import this module; every channel is validated on both sides
// (FR-081). The bearer credential never appears in any schema; Hermes provider
// credentials are accepted only by the bounded write-only setter request.
import { z } from "zod/v4";
import { DesktopNotificationOpenSchema, DesktopNotificationSessionSchema, DesktopNotificationViewSchema } from "./notification-ipc";
import { NAVIGATION_CACHE_INVOKE } from "./navigation-cache-ipc";
import { CHATGPT_PLAN_INVOKE } from "./chatgpt-plan-ipc";
import {AI_USAGE_INVOKE} from "./ai-usage-ipc";
import { LOCAL_CHAT_IMPORT_INVOKE, LOCAL_CHAT_IMPORT_EVENTS } from "./local-chat-import-ipc";
import { CHAT_ELECTRON_PREVIEW_INVOKE } from "./chat-electron-preview-ipc";
import { MAC_TERMINAL_PROBE_INVOKE } from "./mac-terminal-probe-ipc";
import { NativeAppOpenEventSchema } from "./native-app-open";
import { SettingsConnectServiceSchema } from "@matrix-os/contracts";
import { SHARED_APP_DEEP_LINK_EVENTS, SHARED_APP_DEEP_LINK_INVOKE } from "./shared-app-deep-link-ipc";
import { OPEN_FOLDER_DEEP_LINK_EVENTS, OPEN_FOLDER_DEEP_LINK_INVOKE } from "./open-folder-deep-link-ipc";
import { LOCAL_FOLDER_LISTING_INVOKE } from "./local-folder-listing-ipc";
import { STUDIO_PROJECT_CHECKOUT_INVOKE } from "./project-checkout-ipc";
import { NativeAppChatCancellationSchema, NativeAppChatCompletionSchema, NativeAppOpenChatEventSchema } from "./native-app-chat";
import {
  AppGenerateEventSchema,
  OrganizationDriveUploadFolderSchema,
  BuildSourceSchema,
  FileDownloadRequestSchema,
  FileDownloadResultSchema,
  ApprovalDecisionRequestSchema,
  ApprovalIdSchema,
  AgentThreadEventSchema,
  AgentThreadSnapshotSchema,
  CreateAgentThreadRequestSchema,
  CreateAgentTurnErrorSchema,
  CreateAgentTurnRequestSchema,
  CreateAgentTurnResponseSchema,
  CursorSchema,
  FileBrowseRequestSchema,
  FileBrowseResponseSchema,
  FileReadRequestSchema,
  FileReadResponseSchema,
  FileSearchRequestSchema,
  FileSearchResponseSchema,
  FileWriteRequestSchema,
  FileWriteResponseSchema,
  HermesConfigurationChangeRequestSchema,
  HermesConfigurationSchema,
  HermesCredentialRemoveRequestSchema,
  HermesCredentialSetRequestSchema,
  HermesEnvironmentSchema,
  ProjectAgentWorkspaceSchema,
  ReviewSnapshotSchema,
  ReviewSummarySchema,
  MatrixComputerListSchema,
  CollaborativeAppDirectoryItemSchema,
  RuntimeSelectionRequestSchema,
  RuntimeSummarySchema,
  SafeClientErrorSchema,
  SourceControlCreatePullRequestRequestSchema,
  SourceControlCreatePullRequestResponseSchema,
  SourceControlPrepareCommitRequestSchema,
  SourceControlPrepareCommitResponseSchema,
  SupportIdentityResponseSchema,
  ThreadIdSchema,
  RequestIdSchema,
  UserInputAnswerRequestSchema,
  boundedListSchema,
} from "@matrix-os/contracts";
import { CodingAgentProjectWorkspaceRequestSchema } from "./coding-agent-project-workspace";
import {
  DesktopReleaseNotesSchema,
  DesktopUpdateSnapshotSchema,
  DesktopUpdateVersionSchema,
} from "./desktop-update";
import { DesktopAnalyticsDetailSchema } from "./desktop-analytics";
import { TerminalClipboardResultSchema } from "./terminal-clipboard";
import { TERMINAL_WINDOW_EVENTS, TERMINAL_WINDOW_INVOKE } from "./terminal-window";
import { LOCAL_TERMINAL_EVENTS, LOCAL_TERMINAL_INVOKE } from "./local-terminals";
import { STUDIO_HERDR_DISCOVERY_INVOKE } from "./studio-herdr-discovery";
import { SHORTCUT_EVENTS, SHORTCUT_INVOKE } from "./shortcuts-ipc";
import { INSTALLED_APPS_EVENTS, INSTALLED_APPS_INVOKE } from "./installed-apps-ipc";
import { EMBED_PRESENTATION_INVOKE } from "./studio-presentation";
import { WINDOW_APPEARANCE_INVOKE } from "./window-appearance";

const Empty = z.object({}).strict();

const Ok = z.object({ ok: z.boolean() }).strict();
const HermesOk = z.object({ ok: z.literal(true) }).strict();
const CodingAgentCreateTurnRequestSchema = CreateAgentTurnRequestSchema.extend({
  threadId: ThreadIdSchema,
}).strict();
const CodingAgentCreateTurnResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), response: CreateAgentTurnResponseSchema }).strict(),
  z.object({ ok: z.literal(false), error: CreateAgentTurnErrorSchema }).strict(),
]);
const CodingAgentCreateThreadResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), snapshot: AgentThreadSnapshotSchema }).strict(),
  z.object({ ok: z.literal(false), error: SafeClientErrorSchema }).strict(),
]);
const EmbedStateSchema = z.enum([
  "loading",
  "ready",
  "auth-required",
  "host-offline",
  "access-ended",
  "needs-recheck",
  "failed",
]);
const ReviewIdSchema = z.string().regex(/^rev_[A-Za-z0-9_-]{1,128}$/);

// App-wide Chromium zoom factor (webContents.setZoomFactor). Bounded so a
// renderer can never push the UI outside the supported 50%–200% range.
const ZoomFactorSchema = z.number().min(0.5).max(2);
const ZoomFactorResultSchema = z.object({ factor: ZoomFactorSchema }).strict();
const NativeAppVersionResultSchema = z.object({
  version: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
  source: BuildSourceSchema.nullable(),
  channel: z.enum(["stable", "beta", "canary", "dev"]),
}).strict();

const ProfileSchema = z
  .object({
    handle: z.string().min(1).max(64),
    userId: z.string().min(1).max(128),
  })
  .strict();

const BoundsSchema = z
  .object({
    x: z.number().int().min(-16_384).max(16_384),
    y: z.number().int().min(-16_384).max(16_384),
    width: z.number().int().min(0).max(16_384),
    height: z.number().int().min(0).max(16_384),
    cornerRadius: z.number().int().min(0).max(64).optional(),
  })
  .strict();

const PanelLayoutSchema = z
  .object({
    order: z.array(z.string().max(32)).max(12),
    visible: z.record(z.string().max(32), z.boolean()),
    sizes: z.record(z.string().max(32), z.number().min(0).max(100)),
    touchedAt: z.number().int().nonnegative(),
  })
  .strict();

const STATE_KEYS = [
  "windowBounds",
  "lastProjectSlug",
  "panelLayouts",
  "appearance",
  "desktopShell",
  "terminalAppearance",
  "terminalFirstRunLook",
  "terminalFirstRunThemes",
  "recents",
  "projectViews",
  "providerPreferences",
  // Studio (spec 2781): separate from desktopShell so a downgraded build ignores Studio.
  "studioShell",
  "firstRun",
  // keyboardShortcuts is deliberately absent: only shortcuts:set may write it.
] as const;

const MAX_STATE_VALUE_BYTES = 64 * 1024;

const BoundedJsonValue = z.unknown().refine(
  (value) => {
    try {
      return JSON.stringify(value).length <= MAX_STATE_VALUE_BYTES;
    } catch (error: unknown) {
      if (!(error instanceof TypeError)) console.warn("[ipc] state value validation failed", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  },
  { message: "state value too large" },
);

export const INVOKE_CHANNELS = {
  ...TERMINAL_WINDOW_INVOKE,
  ...SHARED_APP_DEEP_LINK_INVOKE,
  ...OPEN_FOLDER_DEEP_LINK_INVOKE,
  ...LOCAL_FOLDER_LISTING_INVOKE,
  ...STUDIO_PROJECT_CHECKOUT_INVOKE,
  ...LOCAL_TERMINAL_INVOKE,
  ...STUDIO_HERDR_DISCOVERY_INVOKE,
  ...CHATGPT_PLAN_INVOKE,
  ...NAVIGATION_CACHE_INVOKE,
  ...LOCAL_CHAT_IMPORT_INVOKE,
  ...CHAT_ELECTRON_PREVIEW_INVOKE,
  ...MAC_TERMINAL_PROBE_INVOKE,
  ...AI_USAGE_INVOKE,
  ...SHORTCUT_INVOKE,
  ...INSTALLED_APPS_INVOKE,
  ...EMBED_PRESENTATION_INVOKE,
  ...WINDOW_APPEARANCE_INVOKE,
  "terminal:read-clipboard-files": { request: Empty, response: TerminalClipboardResultSchema },
  "analytics:flush-complete": { request: Empty, response: Ok },
  "app:open-chat-complete": { request: NativeAppChatCompletionSchema, response: Ok },
  "auth:start-device-flow": {
    request: z.strictObject({ intent: z.enum(["sign-up", "sign-in"]).optional() }),
    response: z
      .object({
        userCode: z.string().min(1).max(32),
        verificationUri: z.string().max(512),
        expiresIn: z.number().int().positive(),
      })
      .strict(),
  },
  "auth:poll": {
    request: Empty,
    response: z
      .object({
        status: z.enum(["pending", "authorized", "expired"]),
        reason: z.enum(["preview_account_mismatch", "denied"]).optional(),
        profile: ProfileSchema.optional(),
      })
      .strict(),
  },
  "auth:status": {
    request: Empty,
    response: z.discriminatedUnion("signedIn", [
      z.object({
        signedIn: z.literal(true),
        handle: z.string().min(1).max(64),
        userId: z.string().min(1).max(128),
        displayName: z.string().max(256).optional(),
        imageUrl: z.string().url().max(2048).optional(),
        email: z.email().max(320).optional(),
        runtimeSlot: z.string().max(64),
        platformHost: z.string().max(256),
        authGeneration: z.number().int().nonnegative(),
      }).strict(),
      z.object({
        signedIn: z.literal(false),
        handle: z.never().optional(),
        userId: z.never().optional(),
        displayName: z.never().optional(),
        imageUrl: z.never().optional(),
        email: z.never().optional(),
        runtimeSlot: z.string().max(64),
        platformHost: z.string().max(256),
        authGeneration: z.number().int().nonnegative(),
      }).strict(),
    ]),
  },
  "auth:sign-out": { request: Empty, response: Ok },
  "auth:session-expired": { request: Empty, response: Ok },
  /** The user's 'Sign in again' after auth:session-rejected: drop the credential, keep the profile. */
  "auth:reauthenticate": { request: Empty, response: Ok },
  "support:get-identity": { request: Empty, response: SupportIdentityResponseSchema },
  "runtime:list-computers": {
    request: Empty,
    response: MatrixComputerListSchema,
  },
  "runtime:select": {
    request: RuntimeSelectionRequestSchema.extend({ selectionId: z.uuid().optional() }),
    response: Ok,
  },
  "runtime:cancel-selection": { request: z.strictObject({ selectionId: z.uuid() }), response: Ok },
  "runtime:get-summary": {
    request: Empty,
    response: RuntimeSummarySchema,
  },
  "runtime:get-project-workspace": {
    request: CodingAgentProjectWorkspaceRequestSchema,
    response: ProjectAgentWorkspaceSchema,
  },
  "notifications:get-preferences": {
    request: DesktopNotificationSessionSchema,
    response: NotificationPreferencesSchema,
  },
  "notifications:update-preferences": {
    request: DesktopNotificationSessionSchema.extend({ preferences: NotificationPreferencesSchema }).strict(),
    response: NotificationPreferencesWriteResultSchema,
  },
  "notifications:list-devices": {
    request: DesktopNotificationSessionSchema,
    response: z.array(NotificationDeviceSchema).max(32),
  },
  "notifications:update-device": {
    request: DesktopNotificationSessionSchema.extend({ deviceId: NotificationDeviceIdSchema, patch: NotificationDevicePatchSchema }).strict(),
    response: NotificationDeviceSchema,
  },
  "notifications:send-test": {
    request: DesktopNotificationSessionSchema.extend({ deviceId: NotificationDeviceIdSchema }).strict(),
    response: NotificationTestResultSchema,
  },
  "runtime:get-hermes-configuration": {
    request: Empty,
    response: HermesConfigurationSchema,
  },
  "runtime:get-hermes-environment": {
    request: Empty,
    response: HermesEnvironmentSchema,
  },
  "runtime:update-hermes-configuration": {
    request: HermesConfigurationChangeRequestSchema,
    response: HermesOk,
  },
  "runtime:set-hermes-credential": {
    request: HermesCredentialSetRequestSchema,
    response: HermesOk,
  },
  "runtime:remove-hermes-credential": {
    request: HermesCredentialRemoveRequestSchema,
    response: HermesOk,
  },
  "runtime:get-reviews": {
    request: z.object({ cursor: CursorSchema.optional() }).strict(),
    response: boundedListSchema(ReviewSummarySchema, 50),
  },
  "runtime:get-review-snapshot": {
    request: z.object({ reviewId: ReviewIdSchema }).strict(),
    response: ReviewSnapshotSchema,
  },
  "runtime:browse-files": {
    request: FileBrowseRequestSchema,
    response: FileBrowseResponseSchema,
  },
  "runtime:search-files": {
    request: FileSearchRequestSchema,
    response: FileSearchResponseSchema,
  },
  "runtime:get-file-content": {
    request: FileReadRequestSchema,
    response: FileReadResponseSchema,
  },
  "runtime:download-file": {
    request: FileDownloadRequestSchema,
    response: FileDownloadResultSchema,
  },
  "runtime:organization-drive-upload": {
    request: z.object({ scopeId: z.uuid(), organizationId: z.string().regex(/^org_[A-Za-z0-9_-]+$/),
      folder: OrganizationDriveUploadFolderSchema, runtimeSlot: z.string().min(1).max(128),
      authGeneration: z.number().int().nonnegative() }).strict(),
    response: z.discriminatedUnion("status", [
      z.object({ status: z.literal("cancelled") }).strict(),
      z.object({ status: z.literal("uploaded"), fileId: z.uuid() }).strict(),
      z.object({ status: z.literal("error"), code: z.enum(["unavailable", "invalid_file", "conflict"]) }).strict(),
    ]),
  },
  "runtime:organization-drive-download": {
    request: z.object({ scopeId: z.uuid(), organizationId: z.string().regex(/^org_[A-Za-z0-9_-]+$/),
      fileId: z.uuid(), runtimeSlot: z.string().min(1).max(128),
      authGeneration: z.number().int().nonnegative() }).strict(),
    response: z.discriminatedUnion("status", [
      z.object({ status: z.literal("cancelled") }).strict(),
      z.object({ status: z.literal("downloaded") }).strict(),
      z.object({ status: z.literal("error"), code: z.enum(["unavailable", "invalid_file", "conflict"]) }).strict(),
    ]),
  },
  "runtime:organization-drive-cancel": {
    request: Empty,
    response: Ok,
  },
  "runtime:cancel-file-download": {
    request: z.object({ requestId: z.uuid() }).strict(),
    response: z.object({ ok: z.boolean() }).strict(),
  },
  "runtime:save-file-content": {
    request: FileWriteRequestSchema,
    response: FileWriteResponseSchema,
  },
  "runtime:prepare-source-commit": {
    request: SourceControlPrepareCommitRequestSchema,
    response: SourceControlPrepareCommitResponseSchema,
  },
  "runtime:create-source-pull-request": {
    request: SourceControlCreatePullRequestRequestSchema,
    response: SourceControlCreatePullRequestResponseSchema,
  },
  "runtime:get-thread-snapshot": {
    request: z.object({ threadId: ThreadIdSchema }).strict(),
    response: AgentThreadSnapshotSchema,
  },
  "runtime:subscribe-thread-events": {
    request: z.object({ threadId: ThreadIdSchema, cursor: CursorSchema.optional() }).strict(),
    response: Ok,
  },
  "runtime:unsubscribe-thread-events": {
    request: z.object({ threadId: ThreadIdSchema }).strict(),
    response: Ok,
  },
  "runtime:submit-approval-decision": {
    request: z
      .object({
        threadId: ThreadIdSchema,
        approvalId: ApprovalIdSchema,
      })
      .extend(ApprovalDecisionRequestSchema.shape)
      .strict(),
    response: AgentThreadSnapshotSchema,
  },
  "runtime:submit-input-answer": {
    request: UserInputAnswerRequestSchema.safeExtend({
      threadId: ThreadIdSchema,
      inputRequestId: RequestIdSchema,
    }),
    response: AgentThreadSnapshotSchema,
  },
  "runtime:create-thread": {
    request: CreateAgentThreadRequestSchema,
    response: CodingAgentCreateThreadResultSchema,
  },
  "runtime:create-turn": {
    request: CodingAgentCreateTurnRequestSchema,
    response: CodingAgentCreateTurnResultSchema,
  },
  // Aborts one running thread. The gateway returns the authoritative aborted
  // snapshot, so the renderer can settle the conversation even when the event
  // stream is disconnected. The clientRequestId is minted in the main process
  // so it always satisfies RequestIdSchema's req_ prefix.
  "runtime:abort-thread": {
    request: z.object({ threadId: ThreadIdSchema }).strict(),
    response: AgentThreadSnapshotSchema,
  },
  // App-wide UI zoom: the renderer owns the persisted factor; main applies it
  // to the sender's webContents and reports menu-driven steps back via the
  // app:zoom-changed event.
  "app:get-preview": { request: Empty, response: DesktopPreviewSummarySchema.nullable() },
  "app:get-dev-run": { request: Empty, response: DesktopDevRunSummarySchema.nullable() },
  "app:get-version": { request: Empty, response: NativeAppVersionResultSchema },
  /** This computer's host name (allowed characters, ≤ 64), "" when unavailable: its default Studio name (Hamed 16:2x). */
  "app:get-device-name": { request: Empty, response: z.strictObject({ deviceName: z.string().max(64) }) },
  "studio:device-id": { request: z.strictObject({ legacyDeviceId: z.uuid().optional() }), response: z.strictObject({ deviceId: z.uuid() }) },
  "terminal-look:detect-ghostty": { request: Empty, response: z.strictObject({ themes: DetectedGhosttyThemesSchema }) },
  "app:get-zoom": { request: Empty, response: ZoomFactorResultSchema },
  "app:set-zoom": {
    request: ZoomFactorResultSchema,
    response: ZoomFactorResultSchema,
  },
  "window:toggle-maximize": { request: Empty, response: Ok },
  "window:get-fullscreen": { request: Empty, response: z.strictObject({ fullscreen: z.boolean() }) },
  /** macOS: "close-only" hides the native traffic lights while Studio draws its own close light (compact chrome). */
  "window:set-traffic-lights": { request: z.strictObject({ mode: z.enum(["all", "close-only"]) }), response: Ok },
  "window:close": { request: Empty, response: Ok },
  /** The main renderer is signed in with its app, Chat and task listeners attached. */
  "window:native-actions-ready": { request: Empty, response: Ok },
  "window:set-titlebar-overlay": {
    request: z.strictObject({ color: z.string().regex(/^#[\da-f]{6}$/i), symbolColor: z.string().regex(/^#[\da-f]{6}$/i) }),
    response: Ok,
  },
  "state:get": {
    request: z.object({ key: z.enum(STATE_KEYS) }).strict(),
    response: z.object({ value: z.unknown() }).strict(),
  },
  "state:set": {
    request: z
      .object({ key: z.enum(STATE_KEYS), value: BoundedJsonValue })
      .strict(),
    response: Ok,
  },
  "state:set-panel-layout": {
    request: z
      .object({ taskKey: z.string().min(1).max(256), layout: PanelLayoutSchema })
      .strict(),
    response: Ok,
  },
  "embed:open": {
    request: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("hosted-shell"),
        bounds: BoundsSchema,
        active: z.boolean().optional(),
      }),
      z.strictObject({
        kind: z.literal("code-editor"),
        bounds: BoundsSchema,
        active: z.boolean().optional(),
      }),
      z.strictObject({
        kind: z.literal("app"),
        slug: z.string().min(1).max(128),
        appIdentity: z.string().min(1).max(256)
          .regex(/^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/)
          .optional(),
        bounds: BoundsSchema,
        active: z.boolean().optional(),
      }),
      z.strictObject({
        kind: z.literal("shared-app"),
        target: CollaborativeAppDirectoryItemSchema,
        bounds: BoundsSchema,
        active: z.boolean().optional(),
      }),
      z.strictObject({
        kind: z.literal("browser"),
        url: z.string().min(1).max(2_048),
        route: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).optional(),
        bounds: BoundsSchema,
        active: z.boolean().optional(),
      }),
    ]),
    response: z.object({ embedId: z.string().min(1).max(64), state: EmbedStateSchema }).strict(),
  },
  "embed:set-bounds": {
    request: z
      .object({ embedId: z.string().min(1).max(64), bounds: BoundsSchema })
      .strict(),
    response: Ok,
  },
  "embed:set-scale": {
    request: z.strictObject({ embedId: z.string().min(1).max(64), factor: ZoomFactorSchema }),
    response: Ok,
  },
  "embed:set-active": {
    request: z.object({ embedId: z.string().min(1).max(64), active: z.boolean() }).strict(),
    response: Ok,
  },
  "embed:deactivate": {
    request: z.object({ embedId: z.string().min(1).max(64) }).strict(),
    response: z.strictObject({
      ok: z.boolean(),
      snapshotDataUrl: z.string()
        .max(4_000_023)
        .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]*={0,2}$/)
        .nullable(),
    }),
  },
  "embed:suspend-all": {
    request: Empty,
    response: Ok,
  },
  // WS-9 C3: routed browser network log and DevTools, per computer slot.
  "browser:network-log": {
    request: z.object({ slot: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/) }).strict(),
    response: z.object({ entries: z.array(z.object({
      at: z.number(), method: z.string().max(16), url: z.string().max(2048), status: z.number().int().nullable(),
      error: z.string().max(120).optional(), resourceType: z.string().max(40).optional(), via: z.string().max(63),
    })).max(500) }),
  },
  "browser:open-devtools": {
    request: z.object({ slot: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/), url: z.string().max(2048) }).strict(),
    response: Ok,
  },
  "embed:reload": {
    request: z.object({ embedId: z.string().min(1).max(64) }).strict(),
    response: Ok,
  },
  "embed:close": {
    request: z.object({ embedId: z.string().min(1).max(64) }).strict(),
    response: Ok,
  },
  "embed:retry-auth": {
    request: z.object({ embedId: z.string().min(1).max(64) }).strict(),
    response: Ok,
  },
  "notifications:view": { request: DesktopNotificationViewSchema, response: Ok },
  "notifications:take-link": { request: Empty, response: z.strictObject({ link: DesktopNotificationOpenSchema.nullable() }) },
  notify: {
    request: z
      .object({
        threadId: z.string().regex(/^thread-\d{1,16}-\d{1,5}$/),
        title: z.string().min(1).max(80),
        body: z.string().max(200),
        kind: z.enum(["done", "failed", "attention", "connection"]),
        session: DesktopNotificationSessionSchema,
      })
      .strict(),
    response: Ok,
  },
  "badge:set": {
    request: z.strictObject({ count: z.number().int().min(0).max(999), session: DesktopNotificationSessionSchema }),
    response: Ok,
  },
  "shell:open-external": {
    request: z
      .object({
        url: z
          .string()
          .max(2048)
          .refine((value) => {
            try {
              return new URL(value).protocol === "https:";
            } catch (error: unknown) {
              if (error instanceof TypeError) return false;
              throw error;
            }
          }, "https urls only"),
      })
      .strict(),
    response: Ok,
  },
  "update:check": {
    request: Empty,
    response: DesktopUpdateSnapshotSchema,
  },
  "update:get-state": {
    request: Empty,
    response: DesktopUpdateSnapshotSchema,
  },
  "update:install": {
    request: Empty,
    response: Ok,
  },
  "update:get-whats-new": {
    request: Empty,
    response: z
      .object({
        release: DesktopReleaseNotesSchema.nullable(),
        shouldOpen: z.boolean(),
      })
      .strict(),
  },
  "update:acknowledge-whats-new": {
    request: z.object({ version: DesktopUpdateVersionSchema }).strict(),
    response: Ok,
  },
} as const;

export const EVENT_CHANNELS = {
  ...LOCAL_TERMINAL_EVENTS,
  ...TERMINAL_WINDOW_EVENTS,
  ...SHARED_APP_DEEP_LINK_EVENTS,
  ...OPEN_FOLDER_DEEP_LINK_EVENTS,
  ...LOCAL_CHAT_IMPORT_EVENTS,
  ...SHORTCUT_EVENTS,
  ...INSTALLED_APPS_EVENTS,
  "app:generate": AppGenerateEventSchema,
  "app:open": NativeAppOpenEventSchema,
  // D29: an app opened Settings › Connect Apps with one service preselected.
  "app:open-settings": z.object({
    section: z.literal("integrations"),
    connect: SettingsConnectServiceSchema,
    runtimeSlot: z.string().min(1).max(64),
    authGeneration: z.number().int().min(0),
  }).strict(),
  "app:open-chat": NativeAppOpenChatEventSchema,
  "app:open-chat-cancel": NativeAppChatCancellationSchema,
  "analytics:capture": DesktopAnalyticsDetailSchema,
  "analytics:flush-requested": Empty,
  /** The computer keeps refusing a sign-in the platform still accepts (t22n P2): offer 'Sign in again'. */
  "auth:session-rejected": z.strictObject({}),
  "auth:changed": z
    .object({
      signedIn: z.boolean(),
      handle: z.string().max(64).optional(),
      displayName: z.string().max(256).optional(),
      imageUrl: z.string().url().max(2048).optional(),
    })
    .strict(),
  "runtime:changed": z.object({ slot: z.string().min(1).max(64) }).strict(),
  "embed:state": z
    .object({
      embedId: z.string().min(1).max(64),
      state: EmbedStateSchema,
    })
    .strict(),
  "notification:clicked": DesktopNotificationOpenSchema,
  "runtime:thread-event": z.object({
    threadId: ThreadIdSchema,
    event: AgentThreadEventSchema,
  }).strict(),
  "runtime:thread-stream-error": z.object({
    threadId: ThreadIdSchema,
    error: SafeClientErrorSchema,
  }).strict(),
  "update:available": z.object({ version: z.string().max(64) }).strict(),
  "update:ready": z.object({ version: z.string().max(64) }).strict(),
  "update:manual-check-requested": z.strictObject({}),
  "update:state-changed": DesktopUpdateSnapshotSchema,
  "window:focus-changed": z.object({ focused: z.boolean() }).strict(),
  "window:fullscreen-changed": z.strictObject({ fullscreen: z.boolean() }),
  "app:zoom-changed": ZoomFactorResultSchema,
} as const;

export type InvokeChannel = keyof typeof INVOKE_CHANNELS;
export type EventChannel = keyof typeof EVENT_CHANNELS;

export type InvokeRequest<C extends InvokeChannel> = z.infer<
  (typeof INVOKE_CHANNELS)[C]["request"]
>;
export type InvokeResponse<C extends InvokeChannel> = z.infer<
  (typeof INVOKE_CHANNELS)[C]["response"]
>;
export type EventPayload<C extends EventChannel> = z.infer<(typeof EVENT_CHANNELS)[C]>;
