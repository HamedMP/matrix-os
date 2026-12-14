// IPC handler registration. Every request and response is validated against
// the shared contract (FR-081); failures are rejected with generic messages
// and logged with detail on the trusted side only.
import type { DesktopReleaseChannel } from "../../shared/channel-identity";
import { INVOKE_CHANNELS, type InvokeChannel, type InvokeRequest, type InvokeResponse } from "../../shared/ipc-contract";
import type { AuthService } from "../auth/auth-service";
import { desktopClientMetadata } from "../auth/device-auth";
import type { EmbedService } from "../embeds/embed-service";
import type { LocalStore, LocalStoreKey } from "../persistence/local-store";
import type { RecordingTarget, ShortcutService } from "../shortcuts/shortcut-service";
import type { DesktopReleaseNotes, DesktopUpdateSnapshot } from "../../shared/desktop-update";
import type { CreateAgentThreadRequest, FileBrowseRequest, FileBrowseResponse, FileReadRequest, FileReadResponse, FileSearchRequest, FileSearchResponse, FileWriteRequest, FileWriteResponse, ProjectAgentWorkspace, ReviewSnapshot, ReviewSummary, RuntimeSummary, SourceControlCreatePullRequestRequest, SourceControlCreatePullRequestResponse, SourceControlPrepareCommitRequest, SourceControlPrepareCommitResponse, SupportIdentityResponse } from "@matrix-os/contracts";
import type { CodingAgentProjectWorkspaceRequest } from "../../shared/coding-agent-project-workspace";
import type { z } from "zod/v4";
import { AgentThreadSnapshotSchema } from "@matrix-os/contracts";
import { clampZoomFactor, DEFAULT_ZOOM_FACTOR } from "../platform/zoom";
import { AppError, categoryMessage, type AppErrorCategory } from "../../shared/app-error";
import { BuildSourceSchema, type BuildSource } from "@matrix-os/contracts";
import { homedir } from "node:os";
import { detectGhosttyThemes } from "../local-terminals/ghostty-themes";

interface IpcMainLike {
  handle(
    channel: string,
    listener: (event: unknown, payload: unknown) => Promise<unknown> | unknown,
  ): void;
}

export interface HandlerContext {
  auth: AuthService;
  store: LocalStore;
  shortcuts: Pick<ShortcutService, "snapshot" | "set" | "setRecording" | "setTerminalClaims">;
  embeds: EmbedService;
  /** WS-9 C3: the routed browser's network log and DevTools, resolved before registration; the channels exist only with it. */
  routedBrowserTools?: { networkLog(slot: string): Array<{ at: number; method: string; url: string; status: number | null; error?: string; resourceType?: string; via: string }>; openDevTools(slot: string, url: string): boolean } | null;
  openExternal: (url: string) => Promise<void>;
  setBadgeCount: (count: number, session: InvokeRequest<"badge:set">["session"]) => void;
  notify: (input: InvokeRequest<"notify">) => void;
  onRuntimeChanged: (slot: string) => void;
  checkUpdate: () => Promise<DesktopUpdateSnapshot>;
  getUpdateSnapshot: () => DesktopUpdateSnapshot;
  installUpdate: () => Promise<boolean> | boolean;
  toggleWindowMaximize: () => void;
  getWindowFullscreen: () => boolean;
  /** The main renderer is signed in with its app, Chat and task listeners attached. */
  nativeActionsReady: () => void;
  /** Rejects invokes from any frame that is not a trusted window allowed on that channel. */
  authorizeSender: (event: unknown, channel: string, payload?: unknown) => boolean;
  openTerminalWindow: () => Promise<void>;
  /** Brings the main window forward, opening Settings there when asked. */
  focusMainWindow: (to?: "settings") => void;
  setTitlebarOverlay: (colors: InvokeRequest<"window:set-titlebar-overlay">) => void;
  setTrafficLights?: (mode: InvokeRequest<"window:set-traffic-lights">["mode"]) => void;
  closeWindow?: () => void;
  /** Native window theme from the applied Appearance (nativeTheme + window backgrounds). */
  /** Returns whether the translucent sidebar material is on (false off macOS). */
  setWindowAppearance?: (appearance: InvokeRequest<"window:set-appearance">) => boolean;
  getWhatsNew: () => Promise<{
    release: DesktopReleaseNotes | null;
    shouldOpen: boolean;
  }>;
  acknowledgeWhatsNew: (version: string) => Promise<void>;
  getPreviewContext?: () => InvokeResponse<"app:get-preview">;
  getDevRunSummary?: () => Promise<InvokeResponse<"app:get-dev-run">>;
  getAppVersion: () => string;
  /** This computer's host name for its default Studio name (Hamed 16:2x); `os.hostname()` when absent. Read once. */
  deviceName?: string;
  /** Build channel; only stable builds raise advisory release-alignment notices. */
  desktopChannel?: DesktopReleaseChannel;
  buildSource: BuildSource | null;
  completeAnalyticsFlush: () => void;
  fetchSupportIdentity: () => Promise<SupportIdentityResponse>;
  fetchRuntimeSummary: () => Promise<RuntimeSummary>;
  fetchProjectWorkspace: (
    request: CodingAgentProjectWorkspaceRequest,
  ) => Promise<ProjectAgentWorkspace>;
  fetchHermesConfiguration: () => Promise<InvokeResponse<"runtime:get-hermes-configuration">>;
  fetchHermesEnvironment: () => Promise<InvokeResponse<"runtime:get-hermes-environment">>;
  updateHermesConfiguration: (
    request: InvokeRequest<"runtime:update-hermes-configuration">,
  ) => Promise<InvokeResponse<"runtime:update-hermes-configuration">>;
  setHermesCredential: (
    request: InvokeRequest<"runtime:set-hermes-credential">,
  ) => Promise<InvokeResponse<"runtime:set-hermes-credential">>;
  removeHermesCredential: (
    request: InvokeRequest<"runtime:remove-hermes-credential">,
  ) => Promise<InvokeResponse<"runtime:remove-hermes-credential">>;
  fetchReviewSummaries: (
    options: { cursor?: string },
  ) => Promise<{ items: ReviewSummary[]; hasMore: boolean; limit: number; nextCursor?: string }>;
  fetchReviewSnapshot: (options: { reviewId: string }) => Promise<ReviewSnapshot>;
  fetchFileBrowse: (request: FileBrowseRequest) => Promise<FileBrowseResponse>;
  fetchFileSearch: (request: FileSearchRequest) => Promise<FileSearchResponse>;
  fetchFileContent: (request: FileReadRequest) => Promise<FileReadResponse>;
  saveFileContent: (request: FileWriteRequest) => Promise<FileWriteResponse>;
  downloadFile: (request: InvokeRequest<"runtime:download-file">) => Promise<InvokeResponse<"runtime:download-file">>;
  cancelFileDownload: (requestId: string) => InvokeResponse<"runtime:cancel-file-download">;
  uploadOrganizationDrive: (request: InvokeRequest<"runtime:organization-drive-upload">) => Promise<InvokeResponse<"runtime:organization-drive-upload">>;
  downloadOrganizationDrive: (request: InvokeRequest<"runtime:organization-drive-download">) => Promise<InvokeResponse<"runtime:organization-drive-download">>;
  cancelOrganizationDriveTransfer: () => InvokeResponse<"runtime:organization-drive-cancel">;
  prepareSourceCommit: (
    request: SourceControlPrepareCommitRequest,
  ) => Promise<SourceControlPrepareCommitResponse>;
  createSourcePullRequest: (
    request: SourceControlCreatePullRequestRequest,
  ) => Promise<SourceControlCreatePullRequestResponse>;
  fetchThreadSnapshot: (
    options: { threadId: string },
  ) => Promise<z.infer<typeof AgentThreadSnapshotSchema>>;
  submitApprovalDecision: (
    request: InvokeRequest<"runtime:submit-approval-decision">,
  ) => Promise<z.infer<typeof AgentThreadSnapshotSchema>>;
  submitInputAnswer: (
    request: InvokeRequest<"runtime:submit-input-answer">,
  ) => Promise<z.infer<typeof AgentThreadSnapshotSchema>>;
  createAgentThread: (
    request: CreateAgentThreadRequest,
  ) => Promise<z.infer<typeof AgentThreadSnapshotSchema>>;
  createAgentTurn: (
    request: InvokeRequest<"runtime:create-turn">,
  ) => Promise<InvokeResponse<"runtime:create-turn">>;
  abortAgentThread: (
    request: InvokeRequest<"runtime:abort-thread">,
  ) => Promise<InvokeResponse<"runtime:abort-thread">>;
  subscribeThreadEvents: (
    request: InvokeRequest<"runtime:subscribe-thread-events">,
  ) => Promise<void>;
  unsubscribeThreadEvents: (
    request: InvokeRequest<"runtime:unsubscribe-thread-events">,
  ) => void;
}

type Handler<C extends InvokeChannel> = (
  payload: InvokeRequest<C>,
  event: unknown,
) => Promise<InvokeResponse<C>> | InvokeResponse<C>;

const PUBLIC_IPC_ERRORS = new Set(["invalid request", "internal error", "embed unavailable"]);

const THREAD_CREATE_ERROR_CODES: Record<AppErrorCategory, string> = {
  unauthorized: "thread_create_unauthorized",
  offline: "thread_create_offline",
  timeout: "thread_create_timeout",
  notFound: "thread_create_not_found",
  server: "thread_create_server",
  misconfigured: "thread_create_misconfigured",
  fatalSession: "thread_create_fatal_session",
};

function threadCreateFailure(error: unknown): InvokeResponse<"runtime:create-thread"> {
  const category: AppErrorCategory = error instanceof AppError ? error.category : "server";
  return {
    ok: false,
    error: {
      code: THREAD_CREATE_ERROR_CODES[category],
      safeMessage: categoryMessage(category),
      retryable: category !== "unauthorized" && category !== "fatalSession",
      recoveryActions: category === "unauthorized" || category === "fatalSession"
        ? ["sign_in"]
        : category === "misconfigured"
          ? ["select_runtime"]
          : ["retry"],
    },
  };
}

// The sender's webContents is the only zoom target; anything else (tests,
// malformed events) degrades to a no-op instead of throwing.
interface ZoomTarget {
  getZoomFactor(): number;
  setZoomFactor(factor: number): void;
}

function zoomTarget(event: unknown): ZoomTarget | null {
  const sender = (event as { sender?: Partial<ZoomTarget> } | null)?.sender;
  if (
    sender &&
    typeof sender.getZoomFactor === "function" &&
    typeof sender.setZoomFactor === "function"
  ) {
    return sender as ZoomTarget;
  }
  return null;
}

// Only the sender's own webContents may pause its menu shortcuts.
function recordingTarget(event: unknown): RecordingTarget | null {
  const sender = (event as { sender?: Partial<RecordingTarget> } | null)?.sender;
  if (
    sender &&
    typeof sender.setIgnoreMenuShortcuts === "function" &&
    typeof sender.isDestroyed === "function"
  ) {
    return sender as RecordingTarget;
  }
  return null;
}

function toWebContentsViewBounds(
  bounds: InvokeRequest<"embed:set-bounds">["bounds"],
  event: unknown,
): InvokeRequest<"embed:set-bounds">["bounds"] {
  const factor = clampZoomFactor(
    zoomTarget(event)?.getZoomFactor() ?? DEFAULT_ZOOM_FACTOR,
  );
  return {
    x: Math.round(bounds.x * factor),
    y: Math.round(bounds.y * factor),
    width: Math.round(bounds.width * factor),
    height: Math.round(bounds.height * factor),
    ...(bounds.cornerRadius !== undefined ? { cornerRadius: Math.round(bounds.cornerRadius * factor) } : {}),
  };
}

export function registerIpcHandlers(ipcMain: IpcMainLike, ctx: HandlerContext): void {
  const buildSource = BuildSourceSchema.nullable().parse(ctx.buildSource);
  // The host name, once, with only the characters the device sign-in allows (it names this computer there too).
  const deviceName = desktopClientMetadata(ctx.deviceName).hostLabel ?? "";
  const { downloadFile, cancelFileDownload, uploadOrganizationDrive, downloadOrganizationDrive,
    cancelOrganizationDriveTransfer } = ctx;
  if (typeof downloadFile !== "function" || typeof cancelFileDownload !== "function"
    || typeof uploadOrganizationDrive !== "function" || typeof downloadOrganizationDrive !== "function"
    || typeof cancelOrganizationDriveTransfer !== "function") {
    throw new Error("download service unavailable");
  }
  if (typeof ctx.authorizeSender !== "function" || typeof ctx.openTerminalWindow !== "function"
    || typeof ctx.focusMainWindow !== "function" || typeof ctx.setTitlebarOverlay !== "function"
    || typeof ctx.nativeActionsReady !== "function") {
    throw new Error("window services unavailable");
  }
  const { shortcuts } = ctx;
  if (!shortcuts || typeof shortcuts.snapshot !== "function" || typeof shortcuts.set !== "function"
    || typeof shortcuts.setRecording !== "function" || typeof shortcuts.setTerminalClaims !== "function") {
    throw new Error("shortcut service unavailable");
  }
  function handle<C extends InvokeChannel>(channel: C, handler: Handler<C>): void {
    ipcMain.handle(channel, async (_event, rawPayload) => {
      if (!ctx.authorizeSender(_event, channel, rawPayload)) {
        console.warn(`[ipc] rejected untrusted sender on ${channel}`);
        throw new Error("invalid request");
      }
      const parsedRequest = INVOKE_CHANNELS[channel].request.safeParse(rawPayload ?? {});
      if (!parsedRequest.success) {
        console.warn(`[ipc] rejected malformed request on ${channel}`);
        throw new Error("invalid request");
      }
      let result: InvokeResponse<C>;
      try {
        result = await handler(parsedRequest.data as InvokeRequest<C>, _event);
      } catch (err: unknown) {
        console.warn(
          `[ipc] handler for ${channel} failed:`,
          err instanceof Error ? err.message : String(err),
        );
        if (err instanceof Error && PUBLIC_IPC_ERRORS.has(err.message)) {
          throw err;
        }
        throw new Error("internal error");
      }
      const parsedResponse = INVOKE_CHANNELS[channel].response.safeParse(result);
      if (!parsedResponse.success) {
        console.warn(`[ipc] handler for ${channel} produced an invalid response`);
        throw new Error("internal error");
      }
      return parsedResponse.data;
    });
  }

  handle("analytics:flush-complete", () => {
    ctx.completeAnalyticsFlush();
    return { ok: true };
  });
  handle("auth:start-device-flow", ({ intent }) => ctx.auth.startDeviceFlow(intent));
  handle("auth:poll", () => ctx.auth.poll());
  handle("auth:status", () => ctx.auth.getStatus());
  handle("auth:sign-out", async () => {
    await ctx.auth.signOut();
    return { ok: true };
  });
  // A renderer 401 is a report: main confirms with the platform before dropping the session (Visual QA 15:59).
  handle("auth:session-expired", async () => {
    await ctx.auth.confirmSessionExpired();
    return { ok: true };
  });
  // t22n P2: the user's 'Sign in again' after auth:session-rejected; the profile stays for a one-click sign-in.
  handle("auth:reauthenticate", async () => {
    await ctx.auth.expireSession();
    return { ok: true };
  });
  handle("support:get-identity", () => ctx.fetchSupportIdentity());

  handle("app:get-preview", () => ctx.getPreviewContext?.() ?? null);
  handle("app:get-dev-run", async () => (await ctx.getDevRunSummary?.()) ?? null);
  handle("app:get-version", () => ({ version: ctx.getAppVersion(), source: buildSource, channel: ctx.desktopChannel ?? "stable" }));
  handle("app:get-device-name", () => ({ deviceName }));
  let detectingThemes: ReturnType<typeof detectGhosttyThemes> | undefined;
  handle("terminal-look:detect-ghostty", async () => {
    detectingThemes ??= detectGhosttyThemes(homedir(), process.env.XDG_CONFIG_HOME).finally(() => { detectingThemes = undefined; });
    return { themes: await detectingThemes };
  });

  handle("runtime:list-computers", () => ctx.auth.listRuntimeComputers());
  let pendingRuntimeSelection: { id: string; abort: AbortController } | undefined;
  handle("runtime:select", async ({ slot, selectionId }) => {
    pendingRuntimeSelection?.abort.abort();
    const pending = selectionId ? { id: selectionId, abort: new AbortController() } : undefined;
    pendingRuntimeSelection = pending;
    try {
      if (pending) await ctx.auth.selectRuntime(slot, pending.abort.signal);
      else await ctx.auth.selectRuntime(slot);
      ctx.onRuntimeChanged(slot);
      return { ok: true };
    } finally {
      if (pendingRuntimeSelection === pending) pendingRuntimeSelection = undefined;
    }
  });
  handle("runtime:cancel-selection", ({ selectionId }) => {
    if (pendingRuntimeSelection?.id === selectionId) pendingRuntimeSelection.abort.abort();
    return { ok: true };
  });
  handle("runtime:get-summary", () => ctx.fetchRuntimeSummary());
  handle("runtime:get-project-workspace", (request) => ctx.fetchProjectWorkspace(request));
  handle("runtime:get-hermes-configuration", () => ctx.fetchHermesConfiguration());
  handle("runtime:get-hermes-environment", () => ctx.fetchHermesEnvironment());
  handle("runtime:update-hermes-configuration", (request) => ctx.updateHermesConfiguration(request));
  handle("runtime:set-hermes-credential", (request) => ctx.setHermesCredential(request));
  handle("runtime:remove-hermes-credential", (request) => ctx.removeHermesCredential(request));
  handle("runtime:get-reviews", (request) => ctx.fetchReviewSummaries(request));
  handle("runtime:get-review-snapshot", (request) => ctx.fetchReviewSnapshot(request));
  handle("runtime:browse-files", (request) => ctx.fetchFileBrowse(request));
  handle("runtime:search-files", (request) => ctx.fetchFileSearch(request));
  handle("runtime:get-file-content", (request) => ctx.fetchFileContent(request));
  handle("runtime:download-file", (request) => downloadFile(request));
  handle("runtime:organization-drive-upload", (request) => uploadOrganizationDrive(request));
  handle("runtime:organization-drive-download", (request) => downloadOrganizationDrive(request));
  handle("runtime:organization-drive-cancel", () => cancelOrganizationDriveTransfer());
  handle("runtime:cancel-file-download", ({ requestId }) => cancelFileDownload(requestId));
  handle("runtime:save-file-content", (request) => ctx.saveFileContent(request));
  handle("runtime:prepare-source-commit", (request) => ctx.prepareSourceCommit(request));
  handle("runtime:create-source-pull-request", (request) => ctx.createSourcePullRequest(request));
  handle("runtime:get-thread-snapshot", (request) => ctx.fetchThreadSnapshot(request));
  handle("runtime:subscribe-thread-events", async (request) => {
    await ctx.subscribeThreadEvents(request);
    return { ok: true };
  });
  handle("runtime:unsubscribe-thread-events", (request) => {
    ctx.unsubscribeThreadEvents(request);
    return { ok: true };
  });
  handle("runtime:submit-approval-decision", (request) => ctx.submitApprovalDecision(request));
  handle("runtime:submit-input-answer", (request) => ctx.submitInputAnswer(request));
  handle("runtime:create-thread", async (request) => {
    try {
      return { ok: true, snapshot: await ctx.createAgentThread(request) };
    } catch (error: unknown) {
      console.warn(
        "[ipc] runtime:create-thread failed:",
        error instanceof AppError ? error.category : error instanceof Error ? error.name : "UnknownError",
      );
      return threadCreateFailure(error);
    }
  });
  handle("runtime:create-turn", (request) => ctx.createAgentTurn(request));
  handle("runtime:abort-thread", (request) => ctx.abortAgentThread(request));

  // The renderer appearance store owns the persisted factor; these handlers
  // only apply/read it on the sender's webContents.
  handle("app:get-zoom", (_payload, event) => {
    const target = zoomTarget(event);
    return { factor: target ? clampZoomFactor(target.getZoomFactor()) : DEFAULT_ZOOM_FACTOR };
  });
  handle("app:set-zoom", ({ factor }, event) => {
    zoomTarget(event)?.setZoomFactor(factor);
    return { factor };
  });
  handle("terminal-window:open", async () => {
    await ctx.openTerminalWindow();
    return { ok: true };
  });
  handle("terminal-window:focus-main", ({ to }) => {
    ctx.focusMainWindow(to);
    return { ok: true };
  });
  // authorizeSender admits only the main window here: the channel is not in the Terminal window's allowlist.
  handle("window:native-actions-ready", () => {
    ctx.nativeActionsReady();
    return { ok: true };
  });
  handle("window:toggle-maximize", () => {
    ctx.toggleWindowMaximize();
    return { ok: true };
  });
  handle("window:get-fullscreen", () => ({ fullscreen: ctx.getWindowFullscreen() }));
  handle("window:set-traffic-lights", ({ mode }) => {
    ctx.setTrafficLights?.(mode);
    return { ok: true };
  });
  handle("window:close", () => {
    ctx.closeWindow?.();
    return { ok: true };
  });
  handle("window:set-titlebar-overlay", (colors) => {
    ctx.setTitlebarOverlay(colors);
    return { ok: true };
  });
  handle("window:set-appearance", (appearance) => {
    if (!ctx.setWindowAppearance) return { ok: false, vibrancy: false };
    return { ok: true, vibrancy: ctx.setWindowAppearance(appearance) };
  });
  handle("state:get", async ({ key }) => ({
    value: await ctx.store.get(key as LocalStoreKey),
  }));
  handle("state:set", async ({ key, value }) => {
    try {
      await ctx.store.setUnknown(key as LocalStoreKey, value);
    } catch (err: unknown) {
      console.warn(
        `[ipc] state:set rejected for key ${key}:`,
        err instanceof Error ? err.message : String(err),
      );
      throw new Error("invalid request");
    }
    return { ok: true };
  });
  handle("state:set-panel-layout", async ({ taskKey, layout }) => {
    try {
      await ctx.store.setPanelLayout(taskKey, layout);
    } catch (err: unknown) {
      console.warn(
        "[ipc] state:set-panel-layout rejected:",
        err instanceof Error ? err.message : String(err),
      );
      throw new Error("invalid request");
    }
    return { ok: true };
  });

  handle("shortcuts:get", () => shortcuts.snapshot());
  // The service rejects invalid or unsaved overrides with "invalid request".
  handle("shortcuts:set", ({ overrides }) => shortcuts.set(overrides));
  handle("shortcuts:set-recording", ({ recording }, event) => {
    const target = recordingTarget(event);
    if (!target) throw new Error("invalid request");
    shortcuts.setRecording(target, recording);
    return { ok: true };
  });
  // authorizeSender admits only the main and Terminal windows' own top-level
  // frames, so an embedded app view cannot claim keys; each sender sets its own.
  handle("shortcuts:set-terminal-claims", ({ bindings }, event) => {
    const sender = (event as { sender?: unknown } | null)?.sender;
    if (typeof sender !== "object" || sender === null) throw new Error("invalid request");
    shortcuts.setTerminalClaims(sender, bindings);
    return { ok: true };
  });

  handle("shell:open-external", async ({ url }) => {
    await ctx.openExternal(url);
    return { ok: true };
  });

  handle("badge:set", ({ count, session }) => {
    ctx.setBadgeCount(count, session);
    return { ok: true };
  });

  handle("notify", (payload) => {
    ctx.notify(payload);
    return { ok: true };
  });

  handle("embed:open", async (request, event) => {
    try {
      const bounds = toWebContentsViewBounds(request.bounds, event);
      if (request.kind === "hosted-shell" || request.kind === "code-editor") {
        return await ctx.embeds.open({ kind: request.kind, bounds, active: request.active });
      }
      if (request.kind === "browser") {
        return await ctx.embeds.open({
          kind: request.kind,
          url: request.url,
          bounds,
          active: request.active,
        });
      }
      if (request.kind === "shared-app") {
        return await ctx.embeds.open({
          kind: request.kind,
          target: request.target,
          bounds,
          active: request.active,
        });
      }
      return await ctx.embeds.open({
        kind: request.kind,
        slug: request.slug,
        appIdentity: request.appIdentity,
        bounds,
        active: request.active,
      });
    } catch (err: unknown) {
      console.warn(
        "[ipc] embed:open failed:",
        err instanceof Error ? err.message : String(err),
      );
      throw new Error("embed unavailable");
    }
  });
  handle("embed:set-bounds", ({ embedId, bounds }, event) => ({
    ok: ctx.embeds.setBounds(embedId, toWebContentsViewBounds(bounds, event)),
  }));
  handle("embed:set-scale", ({ embedId, factor }) => ({
    ok: ctx.embeds.setScale(embedId, factor),
  }));
  handle("embed:set-active", ({ embedId, active }) => ({
    ok: ctx.embeds.setActive(embedId, active),
  }));
  handle("embed:deactivate", ({ embedId }) => ctx.embeds.deactivate(embedId));
  handle("embed:suspend-all", () => ({ ok: ctx.embeds.suspendAll() }));
  handle("embed:reload", async ({ embedId }) => ({ ok: await ctx.embeds.reload(embedId) }));
  const routedTools = ctx.routedBrowserTools;
  if (routedTools) {
    handle("browser:network-log", ({ slot }) => ({ entries: routedTools.networkLog(slot) }));
    handle("browser:open-devtools", ({ slot, url }) => ({ ok: routedTools.openDevTools(slot, url) }));
  }
  handle("embed:close", ({ embedId }) => ({ ok: ctx.embeds.close(embedId) }));
  handle("embed:set-presentation", ({ embedId, presentation }) => ({ ok: ctx.embeds.setPresentation(embedId, presentation) }));
  handle("embed:retry-auth", async ({ embedId }) => {
    try {
      return { ok: await ctx.embeds.retryAuth(embedId) };
    } catch (err: unknown) {
      console.warn(
        "[ipc] embed:retry-auth failed:",
        err instanceof Error ? err.message : String(err),
      );
      return { ok: false };
    }
  });

  handle("update:check", () => ctx.checkUpdate());
  handle("update:get-state", () => ctx.getUpdateSnapshot());
  handle("update:install", async () => ({ ok: await ctx.installUpdate() }));
  handle("update:get-whats-new", () => ctx.getWhatsNew());
  handle("update:acknowledge-whats-new", async ({ version }) => {
    await ctx.acknowledgeWhatsNew(version);
    return { ok: true };
  });
}
