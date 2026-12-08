import { isHerdrSessionName } from "./herdr-labels.js";
import { engineSessionName, newTabSessionName, storedTabEngine, tabSessionName } from "./engine-routing-adapter.js";
import { MigrationInputFence } from "./migration-input-fence.js";
import { NativeDispatchLeases } from "./native-dispatch-leases.js";
import { stopCanonicalNativeHost, tabsRequiringTerminationConfirmation, type NativeTerminalHosts, type NativeTabAdmission, type NativeTabCompletion, type NativeTabReservation } from "./native-host-lifecycle.js";
import { TerminalScrollLineSchema, type TerminalScrollState } from "@matrix-os/contracts";
import {
  TerminalRefSchema,
  TerminalPaneActionSchema,
  TerminalTabIdSchema,
  TerminalWorkspaceIdSchema,
  type TerminalPaneAction,
  type TerminalRef,
  type TerminalTab,
  type TerminalWorkspace,
} from "@matrix-os/contracts";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod/v4";
import { disconnectAttachmentClient } from "./attachment-client-loss.js";
import { openBufferedAttachment } from "./attachment-bootstrap.js";
import { TerminalRateLimitedError, TerminalRuntimeError } from "./errors.js";
import {
  DEFAULT_RESTORE_BUDGET_MS,
  isSessionScopedRestoreFailure,
  sessionScoped,
  WorkspaceRestoreRetries,
  WorkspaceRestoreTimeoutError,
} from "./workspace-restore-retry.js";
import { terminalTabIncarnation } from "./incarnation.js";
import { TerminalCommandStateRefSchema, TerminalCommandStateSchema, type TerminalCommandState } from "./terminal-command-state.js";
import { TerminalCommandResultRefSchema, TerminalCommandResultSchema, type TerminalCommandResult } from './terminal-command-state.js';
import { readTerminalCommandObservation } from './terminal-command-observation.js';
import { archiveEndedTerminalTab, TerminalEndedTabArchiveInputSchema, type TerminalEndedTabArchiveInput } from "./terminal-ended-tab-archive.js";
import { TerminalMouseModeState } from "./mouse-mode-state.js";
import { applyWorkspaceResize, workspaceResizeProposal, type TerminalSizeListener } from "./workspace-resize.js";
import { createViewerOutput } from "./viewer-output.js";
import { sweepHeldPaneExits, type HeldPaneExitSweepResult } from "./held-pane-exit-sweep.js";
import type { TerminalExitRecorder } from "./exit-recorder.js";
import type { HeldPaneExit } from "./terminal-command-state.js";
import { TabCreateRateLimiter, type TabCreateRate } from "./tab-create-rate.js";
import {
  captureTabScreen,
  TerminalScreenCaptureRequestSchema,
  type TerminalScreenCapture,
} from "./screen-capture.js";
import {
  TerminalWorkspaceStore,
  type TerminalRuntimeTabState,
  type RollbackTarget,
  type TerminalRuntimeWorkspaceState,
  type TerminalSnapshot,
} from "./workspace-store.js";
/** Bounds a Zellij call; `deadline` is an absolute epoch-ms time after which it fails. */
export interface ZellijOperationOptions {
  deadline?: number;
}

export interface ZellijRuntimeAdapter {
  migrationPane?(sessionName: string, tabId: number, paneId: string, internalName: string): Promise<{ cwd: string; command: string } | undefined>;
  findTabByInternalNameReadOnly?(sessionName: string, internalName: string,
    expected?: { tabId: number | null; paneId: string | null }): Promise<{ tabId: number; paneId: string } | undefined>;
  getCommandState?(sessionName: string, tabId: number, paneId: string): Promise<TerminalCommandState>;
  /**
   * Plain text of a pane's viewport, or its whole scrollback when `full`.
   * `internalName` (here, `openAttachment` and `writeToPane`) is the tab the
   * caller means; herdr refuses a pane id that no longer names that tab.
   */
  dumpPaneText?(sessionName: string, paneId: string, full: boolean, internalName?: string): Promise<string>;
  getCommandResult?(sessionName: string, tabId: number, paneId: string): Promise<TerminalCommandResult>;
  listHeldPaneExits?(sessionName: string): Promise<HeldPaneExit[]>;
  ensureSession(
    sessionName: string,
    size?: { cols: number; rows: number },
    options?: ZellijOperationOptions,
  ): Promise<void>;
  createTab(sessionName: string, input: {
    internalName: string;
    cwd: string;
    nativeHost?: import("@matrix-os/contracts").TerminalNativeHostRef;
    command?: string[];
  }, options?: ZellijOperationOptions): Promise<{ tabId: number; paneId: string }>;
  openAttachment(sessionName: string, input: {
    paneId: string;
    internalName?: string;
    size: { cols: number; rows: number };
    onData: (data: Uint8Array) => void;
    onExit: (exitCode: number | null) => void;
  }): Promise<ZellijAttachment>;
  subscribeWorkspace(sessionName: string, input: {
    paneIds: string[];
    onEvent: (event: ZellijObserverEvent) => void;
  }): Promise<ZellijObserver>;
  findTabByInternalName?(
    sessionName: string,
    internalName: string,
    /** `includeEnded`: also find a tab whose program already exited (deletion only; restore wants live tabs). */
    options?: ZellijOperationOptions & { includeEnded?: boolean },
  ): Promise<{ tabId: number; paneId: string } | undefined>;
  findTabsByInternalName?(
    sessionName: string,
    internalNames: string[],
    options?: ZellijOperationOptions,
  ): Promise<Record<string, { tabId: number; paneId: string }>>;
  renameTab?(sessionName: string, tabId: number, name: string): Promise<void>;
  /** `internalName`: the tab the caller means; herdr never ends a terminal that no longer carries it. */
  closeTab?(sessionName: string, tabId: number, internalName?: string): Promise<void>;
  /**
   * The exit of a tab whose program finished while it was not observed, where
   * the engine keeps finished terminals (herdr). Undefined: no such record.
   */
  endedTabExit?(sessionName: string, internalName: string): Promise<{ exitCode: number | null } | undefined>;
  deleteSession?(sessionName: string): Promise<void>;
  scrollState?(sessionName: string, paneId: string, line?: number): Promise<TerminalScrollState>;
  resizeSession?(sessionName: string, size: { cols: number; rows: number }): Promise<void>;
  writeToPane?(sessionName: string, paneId: string, data: Uint8Array, internalName?: string): Promise<void>;
  paneAction?(
    sessionName: string,
    tabId: number,
    paneId: string,
    action: TerminalPaneAction,
    internalName?: string,
  ): Promise<void>;
}

export interface ZellijAttachment {
  write(data: Uint8Array): Promise<void>;
  resize(cols: number, rows: number): Promise<void>;
  close(): Promise<void>;
}
export type ZellijObserverEvent =
  | { type: "pane-update"; paneId: string; ansi: string; viewport: string[]; scrollback: string[] }
  /** `exitCode`: the program's own exit code where the engine reports it with the event (herdr). */
  | { type: "pane-closed"; paneId: string; exitCode?: number | null };
export interface ZellijObserverCloseOptions {
  /** Cancel screen dumps while still delivering pane-close events already received. */
  discardPendingSnapshots?: boolean;
  /** Give this held command pane's latest pending update a bounded final capture. */
  finalPaneId?: string;
}
export interface ZellijObserver {
  readonly closed?: boolean;
  close(options?: ZellijObserverCloseOptions): Promise<void>;
}
const DISCARD_OBSERVER_SNAPSHOTS = { discardPendingSnapshots: true };
export interface TerminalRuntimeOptions {
  store: TerminalWorkspaceStore;
  zellij: ZellijRuntimeAdapter;
  nativeHosts?: NativeTerminalHosts;
  maxTabsPerWorkspace?: number;
  maxTabsTotal?: number;
  /** New herdr tabs per window, runtime-wide (spec 2772 E4); default 120 per minute. */
  herdrTabCreateRate?: TabCreateRate;
  maxAttachments?: number;
  maxObservers?: number;
  maxViewersPerTab?: number;
  maxPendingInputBytes?: number;
  viewerTtlMs?: number;
  /** Base backoff for retrying a workspace whose startup restore failed (default 30 s, capped at 10 min). */
  restoreRetryBaseMs?: number;
  /** Time budget for one workspace reconciliation (default 10 s). */
  restoreRetryBudgetMs?: number;
  sweepIntervalMs?: number;
  observerCloseTimeoutMs?: number;
  /** Command tabs write their exit code here, so their exit needs no Zellij call (spec 2706). */
  exits?: TerminalExitRecorder;
  /**
   * How often the held-pane sweep also asks Zellij about commands that write
   * an exit file, in case a record was lost. Default 5 minutes; the first
   * sweep after start always does.
   */
  recordedReconcileMs?: number;
}
export interface TerminalViewer {
  write(data: string | Uint8Array): Promise<void>;
  touch(): void;
  detach(): Promise<void>;
}

interface ViewerState extends TerminalSizeListener {
  disposeOutput: () => void;
  requestedSize?: { cols: number; rows: number };
  id: string;
  lastTouched: number;
  send: (data: Uint8Array) => void | Promise<void>;
  onExit?: (exitCode: number | null) => void | Promise<void>;
}

interface AttachmentState {
  ref: TerminalRef;
  handle: ZellijAttachment;
  viewers: Map<string, ViewerState>;
  mouseModes: TerminalMouseModeState;
  inputFenced?: true;
  migratedWrite?: (data: Uint8Array) => Promise<void>;
  scrollRead?: { at: number; ttl: number; pending: boolean; result: Promise<TerminalScrollState | null> };
}

interface InputQueueState {
  chain: Promise<void>;
  pendingBytes: number;
  lastTouched: number;
  nativeDrainIncarnation?: string;
}

interface ObserverState extends ZellijObserver {
  readonly size: number;
  add(observer: ZellijObserver, restore: () => Promise<ZellijObserver>): void;
  restore(): Promise<ObserverState>;
}

function tabOccupiesAdmission(tab: TerminalTab): boolean {
  return tab.status !== "exited" && tab.status !== "failed";
}

export class TerminalRuntime {
  private readonly store: TerminalWorkspaceStore;
  private readonly zellij: ZellijRuntimeAdapter;
  private readonly maxTabsPerWorkspace: number;
  private readonly maxTabsTotal: number;
  private readonly herdrTabCreates: TabCreateRateLimiter;
  private readonly attachments = new Map<string, AttachmentState>();
  private readonly observers = new Map<string, ObserverState>();
  private readonly observerReservations = new Map<string, number>();
  private readonly nativeHosts?: NativeTerminalHosts;
  private readonly exits?: TerminalExitRecorder;
  private readonly recordedReconcileMs: number;
  private lastRecordedReconcile = Number.NEGATIVE_INFINITY;
  private readonly nativeDispatchLeases = new NativeDispatchLeases();
  /** Saved tabs whose terminal was gone with no exit record since this process started (see `lostTerminals`). */
  private lostTerminalCount = 0;
  private readonly lastInput = new Map<string, number>();
  private untrackedInputAt = Number.NEGATIVE_INFINITY;
  private rollbackFences: Map<string, MigrationInputFence> | undefined;
  private migrationFence: MigrationInputFence | undefined;
  private readonly inputQueues = new Map<string, InputQueueState>();
  private readonly terminatingTabKeys = new Set<string>();
  private readonly closingPaneTabKeys = new Map<string, number>();
  private readonly maxAttachments: number;
  private readonly maxObservers: number;
  private readonly maxViewersPerTab: number;
  private readonly maxPendingInputBytes: number;
  private readonly viewerTtlMs: number;
  private readonly observerCloseTimeoutMs: number;
  private readonly sweepTimer: NodeJS.Timeout;
  private checkpointChain: Promise<void> = Promise.resolve();
  private observerChain: Promise<void> = Promise.resolve();
  private workspaceMutationChain: Promise<void> = Promise.resolve();
  // Workspace mutations are globally serialized, so at most one deletion can
  // own write admission at a time.
  private deletingWorkspaceId: string | null = null;
  private untrackedPaneClosures = 0;
  private observerRetryQueued = false;
  private readonly restoreRetries: WorkspaceRestoreRetries;
  private readonly restoreBudgetMs: number;
  private shuttingDown = false;
  private acceptingObserverEvents = true;

  constructor(options: TerminalRuntimeOptions) {
    this.store = options.store;
    this.zellij = options.zellij;
    this.nativeHosts = options.nativeHosts;
    this.exits = options.exits;
    this.recordedReconcileMs = z.number().int().min(0).max(24 * 60 * 60_000).parse(options.recordedReconcileMs ?? 5 * 60_000);
    this.maxTabsPerWorkspace = z.number().int().min(1).max(10_000).parse(options.maxTabsPerWorkspace ?? 64);
    this.maxTabsTotal = z.number().int().min(this.maxTabsPerWorkspace).max(10_000)
      .parse(options.maxTabsTotal ?? 256);
    this.herdrTabCreates = new TabCreateRateLimiter(options.herdrTabCreateRate);
    this.maxAttachments = options.maxAttachments ?? 128;
    this.maxObservers = z.number().int().min(1).max(1_024).parse(options.maxObservers ?? 128);
    this.maxViewersPerTab = options.maxViewersPerTab ?? 8;
    this.maxPendingInputBytes = options.maxPendingInputBytes ?? 1024 * 1024;
    this.viewerTtlMs = options.viewerTtlMs ?? 2 * 60_000;
    this.observerCloseTimeoutMs = z.number().int().min(1).max(30_000).parse(options.observerCloseTimeoutMs ?? 5_000);
    this.restoreRetries = new WorkspaceRestoreRetries({ baseMs: options.restoreRetryBaseMs });
    this.restoreBudgetMs = z.number().int().min(1).max(60_000)
      .parse(options.restoreRetryBudgetMs ?? DEFAULT_RESTORE_BUDGET_MS);
    this.sweepTimer = setInterval(() => {
      void this.sweepStaleViewers().catch((error: unknown) => {
        console.error("[terminal-runtime] stale viewer sweep failed", error instanceof Error ? error.name : "unknown_error");
      });
      this.queueMissingObserverRetry();
    }, options.sweepIntervalMs ?? 30_000);
    this.sweepTimer.unref();
  }

  async ensureWorkspace(input: { projectId?: string } = {}): Promise<TerminalWorkspace> {
    const workspace = await this.store.ensureWorkspace(input);
    await this.reconcileWorkspace(workspace.id);
    return (await this.listWorkspaces()).find((candidate) => candidate.id === workspace.id)!;
  }

  /**
   * Startup restore. One workspace that cannot be reconciled (for example a
   * stale Zellij server printing unreadable output) must not keep the service
   * from serving every other workspace: it is logged, left untouched in the
   * store, and retried by the periodic sweep with backoff. Only failures that
   * belong to that workspace's session are skipped; store and other failures
   * stay fatal so the service never looks healthy while it cannot persist.
   */
  /**
   * How many saved tabs this process found with no terminal and no exit record
   * (spec 2772 A1): after a herdr-core restart, a holder the new core did not
   * adopt. Zero on engines that keep no finished terminals.
   */
  lostTerminals(): number {
    return this.lostTerminalCount;
  }

  async restoreAll(): Promise<void> {
    for (const workspace of await this.listWorkspaces()) {
      if (workspace.status === "stopped") continue;
      try {
        await this.reconcileWorkspace(workspace.id);
      } catch (error) {
        if (this.shuttingDown || !isSessionScopedRestoreFailure(error)) throw error;
        this.restoreRetries.fail(workspace.id, error);
      }
    }
  }

  createTab(workspaceId: string, input: Parameters<TerminalRuntime["createTabInternal"]>[1]): Promise<TerminalTab> {
    return this.createTabInternal(workspaceId, input);
  }

  async prepareNativeTab(workspaceId: string, input: NativeTabAdmission): Promise<NativeTabReservation> {
    const lease = this.nativeDispatchLeases.begin({ workspaceId, tabId: input.tabId }, input.nativeHost);
    try {
      const tab = await this.createTabInternal(workspaceId, { ...input, accessScope: "owner" }, { kind: "prepare" });
      lease.bind(tab); return { tab, settlementToken: lease.token };
    } catch (error) { lease.cancel(); throw error; }
  }

  completeNativeTab(ref: TerminalRef, input: NativeTabCompletion): Promise<TerminalTab> {
    return this.createTabInternal(ref.workspaceId, { tabId: ref.tabId, name: "", cwd: "", nativeHost: input.nativeHost },
      { kind: "complete", ...input });
  }

  private async createTabInternal(workspaceIdInput: string, input: {
    tabId?: string;
    name: string;
    cwd: string;
    nativeHost?: import("@matrix-os/contracts").TerminalNativeHostRef;
    command?: string[];
    agent?: TerminalTab["agent"];
    git?: TerminalTab["git"];
    accessScope?: TerminalTab["accessScope"];
  }, phase?: { kind: "prepare" } | ({ kind: "complete" } & NativeTabCompletion)): Promise<TerminalTab> {
    const workspaceId = TerminalWorkspaceIdSchema.parse(workspaceIdInput);
    const requestedTabId = input.tabId ? TerminalTabIdSchema.parse(input.tabId) : undefined;
    return this.runWorkspaceMutation(async () => {
      let existing = requestedTabId
        ? await this.store.getTab({ workspaceId, tabId: requestedTabId })
        : undefined;
      if (phase?.kind === "prepare" && existing) throw new TerminalRuntimeError("conflict");
      if (phase?.kind === "complete") {
        if (!existing?.nativeHost?.dispatchPending || !input.nativeHost) throw new TerminalRuntimeError("conflict");
        this.nativeDispatchLeases.consume({ workspaceId, tabId: existing.id }, phase);
        existing = await this.store.completeNativeDispatch({ workspaceId, tabId: existing.id }, phase.expectedIncarnation, input.nativeHost, phase.outcome);
        if (phase.outcome === "never-dispatched") return existing;
        if (!phase.attach || existing.nativeHost?.stopRequested) return this.store.markTabExited({ workspaceId, tabId: existing.id });
        input = { ...input, name: existing.name, cwd: existing.cwd, agent: existing.agent, accessScope: existing.accessScope };
      } else if (existing?.nativeHost?.dispatchPending || existing && existing.status !== "starting") return existing;
      const runtimeWorkspaces = await this.store.listRuntimeWorkspaces();
      const workspace = runtimeWorkspaces.find((candidate) => candidate.id === workspaceId);
      if (!workspace) throw new TerminalRuntimeError("not_found");
      // Herdr-core tabs have a create rate limit. Zellij tabs retain the
      // workspace and machine caps, including in a mixed workspace.
      const countsTowardCaps = !isHerdrSessionName(newTabSessionName(workspace));
      const zellijCount = (candidate: TerminalRuntimeWorkspaceState) => Object.values(candidate.tabs)
        .filter((tab) => tabOccupiesAdmission(tab) && storedTabEngine(candidate, tab) === "zellij").length;
      if (!existing && countsTowardCaps && (zellijCount(workspace) >= this.maxTabsPerWorkspace
        || runtimeWorkspaces.reduce((sum, candidate) => sum + zellijCount(candidate), 0) >= this.maxTabsTotal)) {
        throw new TerminalRuntimeError("capacity");
      }
      // Checked before anything is staged or started, so a refusal leaves nothing behind.
      const retryAfterMs = !existing && !countsTowardCaps ? this.herdrTabCreates.acquire(this.store.currentTime().getTime()) : 0;
      if (retryAfterMs > 0) throw new TerminalRateLimitedError(retryAfterMs);
      const existingTab = existing && workspace.tabs[existing.id];
      const creationSession = existingTab ? tabSessionName(workspace, existingTab) : newTabSessionName(workspace);
      const releaseObserverReservation = this.reserveObserverSlot(`${workspaceId}:${creationSession}`);
      let stagedTab: TerminalTab | undefined = existing;
      let runtimeIds: { tabId: number; paneId: string; launchedAt?: Date; exitRecorded?: boolean } | undefined;
      let createdRuntimeTab = false;
      let sessionName: string | undefined;
      let startupCommand: string[] = [];
      let internalName: string | undefined;
      try {
        const runtimeWorkspace = await this.requireRuntimeWorkspace(workspaceId);
        const restarting = stagedTab && runtimeWorkspace.tabs[stagedTab.id];
        sessionName = restarting ? tabSessionName(runtimeWorkspace, restarting) : newTabSessionName(runtimeWorkspace);
        await this.zellij.ensureSession(sessionName, runtimeWorkspace.canonicalSize);
        // Establish the observer before dispatch as part of actual canonical admission.
        if (phase?.kind === "prepare") await this.restartObserver(workspaceId, DISCARD_OBSERVER_SNAPSHOTS, sessionName);
        stagedTab ??= await this.store.createTab(workspaceId, {
          ...input,
          ...(phase?.kind === "prepare" ? { nativeHost: { ...input.nativeHost!, dispatchPending: true as const } } : {}),
          accessScope: input.accessScope ?? "owner",
        });
        if (phase?.kind === "prepare") return stagedTab;
        const stagedWorkspace = await this.requireRuntimeWorkspace(workspaceId);
        const internalTab = stagedWorkspace.tabs[stagedTab.id];
        internalName = internalTab?.zellijTabName;
        if (!internalTab) throw new Error("Terminal tab staging failed");
        if (internalTab.nativeHost) {
          if (!this.nativeHosts || input.command) throw new TerminalRuntimeError("unavailable");
          startupCommand = await this.nativeHosts.attachCommand(internalTab.nativeHost);
        } else startupCommand = internalTab.startupCommand ?? input.command ?? [];
        runtimeIds = existing
          ? await this.zellij.findTabByInternalName?.(sessionName, internalTab.zellijTabName)
          : undefined;
        if (!runtimeIds) {
          const launch = await this.commandLaunch({ workspaceId, tabId: stagedTab.id }, internalTab.zellijTabName, startupCommand, Boolean(internalTab.nativeHost));
          // The command starts inside createTab: mark the pane's start before it.
          const launchedAt = this.store.currentTime();
          runtimeIds = {
            ...await this.zellij.createTab(sessionName, {
              internalName: internalTab.zellijTabName,
              cwd: internalTab.cwd,
              ...(launch.command ? { command: launch.command } : {}),
            }),
            launchedAt,
            exitRecorded: launch.exitRecorded,
          };
          createdRuntimeTab = true;
        }
        const tab = await this.store.activateTab({ workspaceId, tabId: stagedTab.id }, runtimeIds);
        await this.restartObserver(workspaceId, DISCARD_OBSERVER_SNAPSHOTS, sessionName);
        return tab;
      } catch (error) {
        if (stagedTab?.nativeHost) {
          // Native dispatch may already have happened. Retain canonical I/O recovery
          // rather than deleting a possibly live host association on pane failure.
          await this.store.markTabExited({ workspaceId, tabId: stagedTab.id });
        } else if (stagedTab && sessionName && (!existing || createdRuntimeTab)) {
          try {
            await this.rollbackTabCreation(sessionName, {
              workspaceId,
              tabId: stagedTab.id,
            }, runtimeIds?.tabId, existing ? startupCommand : undefined, internalName);
          } catch (rollbackError) {
            console.error(
              "[terminal-runtime] failed to roll back terminal tab creation",
              rollbackError instanceof Error ? rollbackError.name : "unknown_error",
            );
          }
        }
        throw error;
      } finally {
        releaseObserverReservation();
      }
    });
  }

  listWorkspaces(): Promise<TerminalWorkspace[]> {
    return this.store.listWorkspaces();
  }

  /** A tab's screen from zellij now (see `captureTabScreen`); null means use the snapshot. */
  async captureScreen(input: { workspaceId: string; tabId: string; lines: number }, signal?: AbortSignal): Promise<TerminalScreenCapture | null> {
    const request = TerminalScreenCaptureRequestSchema.parse(input);
    const dump = this.zellij.dumpPaneText?.bind(this.zellij);
    if (!dump || signal?.aborted) return null;
    // Read-only, so it does not join the workspace mutation queue.
    const workspace = await this.store.getRuntimeWorkspace(request.workspaceId);
    return captureTabScreen({ workspace, tabId: request.tabId, lines: request.lines, dump, ...(signal ? { signal } : {}) });
  }

  async getCommandState(refInput: TerminalRef, expectedIncarnation?: string): Promise<TerminalCommandState> {
    const ref = TerminalCommandStateRefSchema.parse({ ...refInput, expectedIncarnation });
    return this.runWorkspaceMutation(async () => {
      if (!this.zellij.getCommandState) return 'unknown';
      const state = TerminalCommandStateSchema.safeParse(await readTerminalCommandObservation({
        store: this.store, ref, expectedIncarnation,
        observe: (session, tab, pane) => this.zellij.getCommandState!(session, tab, pane),
      }));
      return state.success ? state.data : "unknown";
    });
  }

  async getCommandResult(refInput: TerminalRef, expectedIncarnation: string): Promise<TerminalCommandResult> {
    const ref = TerminalCommandResultRefSchema.parse({ ...refInput, expectedIncarnation });
    return this.runWorkspaceMutation(async () => {
      if (!this.zellij.getCommandResult) return { state: 'unknown' };
      const result = TerminalCommandResultSchema.safeParse(await readTerminalCommandObservation({
        store: this.store, ref, expectedIncarnation,
        observe: (session, tab, pane) => this.zellij.getCommandResult!(session, tab, pane),
      }));
      return result.success ? result.data : { state: 'unknown' };
    });
  }

  private reconcileWorkspace(workspaceId: string, onlySession?: string, missingObserverOnly = false): Promise<void> {
    return this.runWorkspaceMutation(async () => {
      if (this.shuttingDown || missingObserverOnly && this.observers.get(`${workspaceId}:${onlySession}`)?.size !== 0) return;
      const workspace = await this.requireRuntimeWorkspace(workspaceId);
      const sessions = onlySession ? [onlySession] : [...new Set([newTabSessionName(workspace),
        ...Object.values(workspace.tabs).map((tab) => tabSessionName(workspace, tab))])];
      let failures = 0;
      let failed: unknown;
      for (const session of sessions) {
        const key = `${workspaceId}:${session}`;
        try {
          await this.reconcileSession(workspace, session, Date.now() + this.restoreBudgetMs);
          this.restoreRetries.clear(key);
        } catch (error) {
          if (!isSessionScopedRestoreFailure(error) || sessions.length === 1) throw error;
          this.restoreRetries.fail(key, error);
          failures++;
          failed = error;
        }
      }
      if (failures === sessions.length) throw failed;
    });
  }

  private async reconcileSession(workspace: TerminalRuntimeWorkspaceState, session: string, deadline: number): Promise<void> {
    const workspaceId = workspace.id;
    const options = { deadline };
    const checkDeadline = () => {
      if (Date.now() >= deadline) {
        throw new WorkspaceRestoreTimeoutError();
      }
    };
    const sessionTabs = Object.values(workspace.tabs).filter((tab) => tabSessionName(workspace, tab) === session);
    const needsObserver = sessionTabs
      .some((tab) => (
        tab.status === "starting"
          ? tab.startupCommand !== undefined
          : tab.status !== "exited" && tab.status !== "failed"
      ));
    const releaseObserverReservation = needsObserver
      ? this.reserveObserverSlot(`${workspaceId}:${session}`)
      : () => undefined;
    try {
      const restorableTabs = sessionTabs
        .filter((tab) => tab.status !== "exited" && tab.status !== "failed")
        .sort((left, right) => left.order - right.order);
      await sessionScoped(() => this.zellij.ensureSession(session, workspace.canonicalSize, options));
      const recoveredTabs = restorableTabs.length && this.zellij.findTabsByInternalName
        ? await sessionScoped(() => this.zellij.findTabsByInternalName!(session, restorableTabs.map((tab) => tab.zellijTabName), options))
        : undefined;
      for (const tab of restorableTabs) {
        checkDeadline();
        // Stop fences survive restart. Restore must never rerun a native launch or recover proof.
        if (tab.previousEngine || tab.nativeHost?.stopRequested) continue;
        const nativeHost = tab.nativeHost;
        if (nativeHost && (!this.nativeHosts
          || (await sessionScoped(() => this.nativeHosts!.inspect(nativeHost, options))).status !== "running")) {
          // An answer that arrived past the deadline is not proof the host ended.
          checkDeadline();
          await this.store.markTabExited({ workspaceId, tabId: tab.id });
          continue;
        }
        let ids: { tabId: number; paneId: string; launchedAt?: Date; exitRecorded?: boolean } | undefined = recoveredTabs
          ? recoveredTabs[tab.zellijTabName]
          : this.zellij.findTabByInternalName
            ? await sessionScoped(() => this.zellij.findTabByInternalName!(session, tab.zellijTabName, options))
            : undefined;
        // A live label at a different Herdr address cannot replace the saved holder.
        if (ids && isHerdrSessionName(session) && tab.zellijTabId !== null && tab.zellijPaneId !== null
          && (ids.tabId !== tab.zellijTabId || ids.paneId !== tab.zellijPaneId)) {
          await sessionScoped(async () => { throw new TerminalRuntimeError("unavailable"); });
        }
        if (tab.status === "starting" && tab.startupCommand === undefined) {
          // Records without startup intent predate stable client-supplied tab
          // IDs. Recover an already-created Zellij tab when possible; an
          // absent one cannot be retried by a client and must stop consuming
          // admission capacity.
          if (ids) await this.store.activateTab({ workspaceId, tabId: tab.id }, ids);
          else await this.store.markTabExited({ workspaceId, tabId: tab.id });
          continue;
        }
        if (!ids && nativeHost) {
          const command = await sessionScoped(() => this.nativeHosts!.attachCommand(nativeHost));
          const launchedAt = this.store.currentTime();
          ids = {
            ...await sessionScoped(() => this.zellij.createTab(session, {
              internalName: tab.zellijTabName, cwd: tab.cwd, command,
            }, options)),
            launchedAt,
          };
        }
        if (!ids) {
          if (tab.status !== "starting") {
            // The program ended while nobody observed it. An engine that keeps finished
            // terminals still has its exit code; none at all means the terminal was lost.
            const ended = this.zellij.endedTabExit
              ? await sessionScoped(() => this.zellij.endedTabExit!(session, tab.zellijTabName))
              : null;
            checkDeadline();
            if (ended === undefined) {
              this.lostTerminalCount += 1;
              console.error("[terminal-runtime] saved terminal is gone with no exit record");
            }
            await this.store.markTabExited({ workspaceId, tabId: tab.id }, ended?.exitCode ?? null);
            continue;
          }
          const launch = await this.commandLaunch({ workspaceId, tabId: tab.id }, tab.zellijTabName, tab.startupCommand, false);
          const launchedAt = this.store.currentTime();
          ids = {
            ...await sessionScoped(() => this.zellij.createTab(session, {
              internalName: tab.zellijTabName,
              cwd: tab.cwd,
              ...(launch.command ? { command: launch.command } : {}),
            }, options)),
            launchedAt,
            exitRecorded: launch.exitRecorded,
          };
        }
        await this.store.activateTab({ workspaceId, tabId: tab.id }, ids);
      }
      checkDeadline();
      await this.restartObserver(workspaceId, DISCARD_OBSERVER_SNAPSHOTS, session);
    } finally {
      releaseObserverReservation();
    }
  }

  async archiveEndedTab(refInput: TerminalRef, inputRaw: TerminalEndedTabArchiveInput): Promise<TerminalTab> {
    const ref = TerminalRefSchema.parse(refInput);
    const input = TerminalEndedTabArchiveInputSchema.parse(inputRaw);
    return this.runWorkspaceMutation(async () => {
      const key = refKey(ref);
      const release = this.reservePaneClosure(key);
      try {
        await this.drainTabInput(key);
        return await archiveEndedTerminalTab(this.store, this.zellij, ref, input);
      } finally { release(); }
    });
  }

  renameTab(refInput: TerminalRef, input: { name: string; baseRevision: number }): Promise<TerminalTab> {
    // The display name is owner metadata. Zellij's random internal name is the
    // durable identity used by reconciliation and must survive a UI rename.
    return this.store.renameTab(refInput, input);
  }

  reorderTabs(workspaceId: string, input: { tabIds: string[]; baseRevision: number }): Promise<TerminalWorkspace> {
    return this.store.reorderTabs(workspaceId, input);
  }

  updateTabUiState(ref: TerminalRef, input: {
    placement?: "active" | "background";
    lastSeenSeq?: number | null;
    pinned?: boolean;
    baseRevision: number;
  }): Promise<TerminalTab> {
    return this.store.updateTabUiState(ref, input);
  }

  resize(refInput: TerminalRef, input: {
    mode: "hard" | "soft";
    size: { cols: number; rows: number };
  }, viewerId?: string, expectedIncarnation?: string): Promise<TerminalWorkspace> {
    return this.runWorkspaceMutation(async () => {
      const ref = TerminalRefSchema.parse(refInput);
      const workspace = await this.requireRuntimeWorkspace(ref.workspaceId);
      const tab = workspace.tabs[ref.tabId];
      if (!tab || (expectedIncarnation && terminalTabIncarnation(tab) !== expectedIncarnation)) throw new TerminalRuntimeError("not_found");
      if (input.mode === "soft" && !viewerId) return (await this.listWorkspaces()).find((item) => item.id === ref.workspaceId)!;
      await this.sweepStaleViewers();
      const size = workspaceResizeProposal({ ref, size: input.size, mode: input.mode, viewerId, attachments: this.attachments.values() });
      if (!size) return (await this.listWorkspaces()).find((item) => item.id === ref.workspaceId)!;
      const updated = await this.store.updateCanonicalSize(ref.workspaceId, size);
      await applyWorkspaceResize({
        workspace: updated,
        resizeSession: async () => { await this.zellij.resizeSession?.(tabSessionName(workspace, tab), updated.canonicalSize); },
        attachments: this.attachments.values(),
        closeEmpty: (attachmentRef) => this.closeAttachment(refKey(attachmentRef)),
      });
      return updated;
    });
  }

  async terminateTab(refInput: TerminalRef, expectedIncarnation?: string): Promise<void> {
    await this.finishTab(refInput, false, expectedIncarnation);
  }

  async deleteTab(refInput: TerminalRef): Promise<void> {
    await this.finishTab(refInput, true);
  }

  private async finishTab(refInput: TerminalRef, removeCanonicalRecord: boolean, expectedIncarnation?: string): Promise<void> {
    const ref = TerminalRefSchema.parse(refInput);
    const key = refKey(ref);
    if (this.terminatingTabKeys.has(key)) throw new TerminalRuntimeError("conflict");
    if (this.terminatingTabKeys.size >= this.maxAttachments * 2) {
      throw new TerminalRuntimeError("capacity");
    }
    this.terminatingTabKeys.add(key);
    try {
      await this.runWorkspaceMutation(async () => {
        const workspace = await this.requireRuntimeWorkspace(ref.workspaceId);
        const tab = workspace.tabs[ref.tabId];
        if (!tab || (expectedIncarnation && terminalTabIncarnation(tab) !== expectedIncarnation)) throw new TerminalRuntimeError("not_found");
        try { await this.fenceNativeInput(ref, tab); }
        finally { await this.drainTabInput(key); }
        await stopCanonicalNativeHost(this.store, this.nativeHosts, ref);
        const terminalAlreadyExited = tab.status === "exited" || tab.status === "failed";
        let zellijTabId = terminalAlreadyExited ? null : tab.zellijTabId;
        if (removeCanonicalRecord && terminalAlreadyExited) {
          if (!this.zellij.findTabByInternalName) throw new TerminalRuntimeError("unavailable");
          // Deleting removes the ended terminal and its retained output too.
          zellijTabId = (await this.zellij.findTabByInternalName(
            tabSessionName(workspace, tab),
            tab.zellijTabName,
            { includeEnded: true },
          ))?.tabId ?? null;
        }
        if (zellijTabId === null && tab.status === "starting") {
          if (!this.zellij.findTabByInternalName) throw new TerminalRuntimeError("unavailable");
          zellijTabId = (await this.zellij.findTabByInternalName(
            tabSessionName(workspace, tab),
            tab.zellijTabName,
          ))?.tabId ?? null;
        }
        if (zellijTabId !== null && !this.zellij.closeTab) {
          throw new TerminalRuntimeError("unavailable");
        }
        await this.closeAttachment(key, true);
        if (zellijTabId !== null) {
          await this.zellij.closeTab!(tabSessionName(workspace, tab), zellijTabId, tab.zellijTabName);
        }
        if (removeCanonicalRecord) await this.store.removeTab(ref);
        else await this.store.markTabExited(ref);
        await this.restartObserver(ref.workspaceId, DISCARD_OBSERVER_SNAPSHOTS, tabSessionName(workspace, tab));
      });
    } finally {
      this.terminatingTabKeys.delete(key);
    }
  }

  async writeInput(refInput: TerminalRef, dataInput: string, expectedIncarnation?: string): Promise<void> {
    const ref = TerminalRefSchema.parse(refInput);
    await this.enqueueWrite(ref, dataInput, async (data) => {
      const workspace = await this.requireRuntimeWorkspace(ref.workspaceId);
      const tab = workspace.tabs[ref.tabId];
      if (!tab || tab.zellijPaneId === null
        || (expectedIncarnation && terminalTabIncarnation(tab) !== expectedIncarnation)) throw new TerminalRuntimeError("not_found");
      const draining = tab.status === "unavailable" && tab.nativeHost?.stopRequested && !tab.nativeHost.managerStopped
        && this.inputQueues.get(refKey(ref))?.nativeDrainIncarnation === terminalTabIncarnation(tab);
      if ((!draining && tab.status !== "running" && tab.status !== "idle") || !this.zellij.writeToPane)
        throw new TerminalRuntimeError("unavailable");
      await this.zellij.writeToPane(tabSessionName(workspace, tab), tab.zellijPaneId, data, tab.zellijTabName);
    });
  }

  async scrollState(refInput: TerminalRef, line?: number): Promise<TerminalScrollState | null> {
    const ref = TerminalRefSchema.parse(refInput);
    if (line !== undefined) TerminalScrollLineSchema.parse(line);
    const attachment = this.attachments.get(refKey(ref));
    if (!attachment || !this.zellij.scrollState) return null;
    if (line === undefined && attachment.scrollRead && (attachment.scrollRead.pending || Date.now() - attachment.scrollRead.at < attachment.scrollRead.ttl)) {
      return attachment.scrollRead.result;
    }
    const read = async () => {
      try {
        const workspace = await this.requireRuntimeWorkspace(ref.workspaceId);
        const tab = workspace.tabs[ref.tabId];
        if (!tab?.zellijPaneId) return null;
        return await this.zellij.scrollState!(tabSessionName(workspace, tab), tab.zellijPaneId, line);
      } catch (error: unknown) {
        console.warn("[terminal-runtime] native scroll unavailable", error instanceof Error ? error.name : "unknown_error");
        return null;
      }
    };
    // Writes share the workspace mutation queue; polling shares one in-flight query per tab.
    const previous = attachment.scrollRead?.result;
    const result = line === undefined
      ? (previous ? previous.then(read) : read())
      : this.runWorkspaceMutation(async () => { await previous; return read(); });
    const entry = { at: Date.now(), ttl: 500, pending: true, result };
    attachment.scrollRead = entry;
    void result.then((state) => { entry.pending = false; entry.at = Date.now(); entry.ttl = state ? 500 : 5_000; }).catch((error: unknown) => {
      console.warn("[terminal-runtime] native scroll query failed", error instanceof Error ? error.name : "unknown_error");
    });
    return result;
  }

  async paneAction(refInput: TerminalRef, actionInput: TerminalPaneAction): Promise<void> {
    const ref = TerminalRefSchema.parse(refInput);
    const action = TerminalPaneActionSchema.parse(actionInput);
    const key = refKey(ref);
    const release = action.type === "close" ? this.reservePaneClosure(key) : undefined;
    try {
      await this.runWorkspaceMutation(async () => {
        const workspace = await this.requireRuntimeWorkspace(ref.workspaceId);
        const tab = workspace.tabs[ref.tabId];
        if (!tab || tab.zellijTabId === null || tab.zellijPaneId === null || !this.zellij.paneAction)
          throw new Error("Terminal tab unavailable");
        if (action.type === "close") {
          try { await this.fenceNativeInput(ref, tab); }
          finally { await this.drainTabInput(key); }
          await stopCanonicalNativeHost(this.store, this.nativeHosts, ref);
        }
        await this.zellij.paneAction(tabSessionName(workspace, tab), tab.zellijTabId, tab.zellijPaneId, action, tab.zellijTabName);
      });
    } finally { release?.(); }
  }

  async deletionImpact(workspaceIdInput: string): Promise<{ runningTabs: number; tabs: TerminalTab[] }> {
    const workspaceId = TerminalWorkspaceIdSchema.parse(workspaceIdInput);
    const workspace = (await this.listWorkspaces()).find((item) => item.id === workspaceId);
    if (!workspace) throw new TerminalRuntimeError("not_found");
    const tabs = await tabsRequiringTerminationConfirmation(workspace.tabs, this.nativeHosts);
    return { runningTabs: tabs.length, tabs };
  }

  async deleteWorkspace(workspaceIdInput: string, input: { confirmTerminate: boolean }): Promise<void> {
    const workspaceId = TerminalWorkspaceIdSchema.parse(workspaceIdInput);
    await this.runWorkspaceMutation(async () => {
      if (!input.confirmTerminate && (await this.deletionImpact(workspaceId)).runningTabs > 0) {
        throw new TerminalRuntimeError("confirmation_required");
      }
      const workspace = await this.requireRuntimeWorkspace(workspaceId);
      if (!this.zellij.deleteSession) throw new TerminalRuntimeError("unavailable");
      this.deletingWorkspaceId = workspaceId;
      try {
        const tabs = Object.values(workspace.tabs);
        // Without confirmation, the read-only recheck proved that no host needs a stop.
        try {
          if (input.confirmTerminate) {
            for (const tab of tabs) await this.fenceNativeInput({ workspaceId, tabId: tab.id }, tab);
          }
        } finally { await this.drainWorkspaceInput(workspaceId); }
        if (input.confirmTerminate) {
          for (const tab of tabs) await stopCanonicalNativeHost(this.store, this.nativeHosts, { workspaceId, tabId: tab.id });
        }
        for (const key of [...this.attachments.keys()]) {
          if (key.startsWith(`${workspaceId}:`)) await this.closeAttachment(key, true);
        }
        const operation = this.observerChain.then(async () => {
          for (const [key, observer] of this.observers) {
            if (!key.startsWith(`${workspaceId}:`)) continue;
            await observer.close(DISCARD_OBSERVER_SNAPSHOTS);
            this.observers.delete(key);
          }
          const sessions = new Set([newTabSessionName(workspace), ...tabs.map((tab) => tabSessionName(workspace, tab))]);
          for (const session of sessions) await this.zellij.deleteSession!(session);
          await this.store.removeWorkspace(workspaceId);
        });
        this.observerChain = operation.catch((error: unknown) => {
          console.error(
            "[terminal-runtime] failed to delete terminal workspace",
            error instanceof Error ? error.name : "unknown_error",
          );
        });
        await operation;
      } finally {
        if (this.deletingWorkspaceId === workspaceId) this.deletingWorkspaceId = null;
      }
    });
  }

  attach(refInput: TerminalRef, input: TerminalSizeListener & {
    viewerId: string;
    expectedIncarnation?: string;
    send: (data: Uint8Array) => void | Promise<void>;
    onExit?: (exitCode: number | null) => void | Promise<void>;
  }): Promise<TerminalViewer> {
    return this.runWorkspaceMutation(() => this.attachNow(refInput, input));
  }

  private async attachNow(refInput: TerminalRef, input: TerminalSizeListener & {
    viewerId: string;
    expectedIncarnation?: string;
    send: (data: Uint8Array) => void | Promise<void>;
    onExit?: (exitCode: number | null) => void | Promise<void>;
  }): Promise<TerminalViewer> {
    const ref = TerminalRefSchema.parse(refInput);
    const viewerId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/).parse(input.viewerId);
    if (input.expectedIncarnation) {
      const workspace = await this.requireRuntimeWorkspace(ref.workspaceId);
      const tab = workspace.tabs[ref.tabId];
      if (!tab || terminalTabIncarnation(tab) !== input.expectedIncarnation) throw new TerminalRuntimeError("not_found");
    }
    await this.sweepStaleViewers();
    const key = refKey(ref);
    let attachment = this.attachments.get(key);
    if (attachment?.inputFenced) throw new TerminalRuntimeError("unavailable");
    let bootstrap: Awaited<ReturnType<typeof openBufferedAttachment>> | undefined;
    if (!attachment) {
      if (this.attachments.size >= this.maxAttachments) throw new TerminalRuntimeError("capacity");
      const workspace = await this.requireRuntimeWorkspace(ref.workspaceId);
      const tab = workspace.tabs[ref.tabId];
      if (!tab || tab.zellijPaneId === null) throw new TerminalRuntimeError("not_found");
      if (tab.nativeHost?.stopRequested) throw new TerminalRuntimeError("unavailable");
      const paneId = tab.zellijPaneId;
      const next: AttachmentState = {
        ref,
        handle: undefined as unknown as ZellijAttachment,
        viewers: new Map(),
        mouseModes: new TerminalMouseModeState(),
      };
      let openingExit: { exitCode: number | null; release: () => void } | undefined;
      try {
        bootstrap = await openBufferedAttachment((onData) => this.zellij.openAttachment(tabSessionName(workspace, tab), {
          paneId,
          internalName: tab.zellijTabName,
          size: workspace.canonicalSize,
          onData: (data) => {
            next.mouseModes.observe(data);
            onData(data);
          },
          onExit: (exitCode) => {
            if (!this.attachments.has(key)) { openingExit ??= { exitCode, release: this.reservePaneClosure(key) }; return; }
            const releasePaneClosure = this.reservePaneClosure(key);
            void this.runWorkspaceMutation(async () => {
              try {
                await disconnectAttachmentClient({
                  current: () => this.attachments.get(key) === next,
                  viewers: [...next.viewers.values()],
                  close: () => this.closeAttachment(key, true),
                });
              } finally { releasePaneClosure(); }
            }).catch((error: unknown) => { console.error("[terminal-runtime] failed to disconnect terminal client", error); });
          },
        }), (data) => { void this.broadcast(key, data); });
        next.handle = bootstrap.handle;
        this.attachments.set(key, next);
        if (openingExit) { await this.closeAttachment(key, true); throw new Error("Terminal tab unavailable"); }
      } finally { openingExit?.release(); }
      attachment = next;
    }
    if (!attachment.viewers.has(viewerId) && attachment.viewers.size >= this.maxViewersPerTab) {
      throw new TerminalRuntimeError("capacity");
    }
    const send = createViewerOutput(input.send);
    attachment.viewers.get(viewerId)?.disposeOutput();
    attachment.viewers.set(viewerId, {
      id: viewerId,
      lastTouched: Date.now(),
      send,
      disposeOutput: send.dispose,
      ...(input.onExit ? { onExit: input.onExit } : {}),
      ...(input.onCanonicalSize ? { onCanonicalSize: input.onCanonicalSize } : {}),
      ...(input.onDisconnect ? { onDisconnect: input.onDisconnect } : {}),
    });
    const mouseInitialization = attachment.mouseModes.bootstrap();
    if (mouseInitialization) {
      try {
        // The same ordered sender delivers initialization and later live output.
        await send(mouseInitialization);
      } catch (error: unknown) {
        send.dispose();
        attachment.viewers.delete(viewerId);
        if (attachment.viewers.size === 0) await this.closeAttachment(key);
        throw error;
      }
    }
    bootstrap?.flush();
    let detached = false;
    return {
      write: async (data) => {
        if (detached) throw new TerminalRuntimeError("conflict");
        const viewer = attachment!.viewers.get(viewerId);
        if (!viewer) throw new TerminalRuntimeError("unavailable");
        viewer.lastTouched = Date.now();
        await this.enqueueWrite(ref, data, (encoded) => (attachment!.migratedWrite ?? attachment!.handle.write.bind(attachment!.handle))(encoded), true);
      },
      touch: () => {
        if (detached) return;
        const viewer = attachment!.viewers.get(viewerId);
        if (!viewer || viewer.send !== send) throw new TerminalRuntimeError("unavailable");
        viewer.lastTouched = Date.now();
      },
      detach: async () => {
        if (detached) return;
        detached = true;
        send.dispose();
        if (attachment!.viewers.get(viewerId)?.send === send) attachment!.viewers.delete(viewerId);
        if (attachment!.viewers.size === 0) await this.closeAttachment(key);
      },
    };
  }

  recentlyTyped(ref: TerminalRef, now: number): boolean {
    const key = refKey(ref);
    return now - Math.max(this.lastInput.get(key) ?? -Infinity, this.untrackedInputAt) < 60_000
      || (this.inputQueues.get(key)?.pendingBytes ?? 0) > 0;
  }

  moveEngine(ref: TerminalRef, target: Parameters<TerminalWorkspaceStore["commitEngineMove"]>[2], expected: TerminalRuntimeTabState,
    recheck: (signal: AbortSignal) => Promise<boolean>, beforeCommit: () => void): Promise<boolean> {
    return this.runWorkspaceMutation(async () => {
      const key = refKey(ref);
      if (this.shuttingDown || this.terminatingTabKeys.has(key) || this.closingPaneTabKeys.has(key)) return false;
      if (target.engine === "zellij") await this.exits?.clear(expected.zellijTabName);
      const fence = new MigrationInputFence(key);
      this.migrationFence = fence;
      const { promise: expired, resolve: expire } = Promise.withResolvers<boolean>();
      fence.signal.addEventListener("abort", () => expire(false), { once: true });
      let committed = false;
      const writer = (data: Uint8Array) => this.zellij.writeToPane!(
        engineSessionName(refSession, target.engine), target.paneId, data, expected.zellijTabName,
      );
      let refSession = "";
      try {
        if (!await Promise.race([recheck(fence.signal), expired])) return false;
        const workspace = await this.requireRuntimeWorkspace(ref.workspaceId);
        refSession = workspace.zellijSessionName;
        const current = workspace.tabs[ref.tabId];
        if (!current || current.zellijTabName !== expected.zellijTabName || current.zellijTabId !== expected.zellijTabId
          || current.zellijPaneId !== expected.zellijPaneId || current.zellijPaneAssignedAt !== expected.zellijPaneAssignedAt
          || current.engine !== expected.engine || current.status !== expected.status) return false;
        // A redraw or rename during capture can advance the revision without
        // changing the physical pane. Commit against the fresh store revision.
        await this.store.commitEngineMove(ref, current, target, () => {
          beforeCommit();
          if (this.closingPaneTabKeys.has(key)) throw new TerminalRuntimeError("conflict");
          fence.commit();
        });
        committed = true;
      } catch (error) {
        if (!fence.signal.aborted) throw error;
        return false;
      } finally {
        if (committed) {
          const attachment = this.attachments.get(key);
          if (attachment) attachment.migratedWrite = writer;
        }
        this.migrationFence = undefined;
        fence.finish(committed ? writer : undefined);
      }
      await this.disconnectMigratedViewers(key);
      await this.refreshMigratedWorkspace(ref.workspaceId);
      return true;
    });
  }

  private async disconnectMigratedViewers(key: string) {
    const attachment = this.attachments.get(key);
    if (attachment) {
      const viewers = [...attachment.viewers.values()];
      await this.closeAttachment(key, true).catch((error: unknown) => {
        console.warn("[terminal-runtime] migrated terminal attachment close failed", error);
      });
      for (const viewer of viewers) {
        try { viewer.onDisconnect?.(); }
        catch (error) { console.warn("[terminal-runtime] migration disconnect failed", error); }
      }
    }
  }

  private async refreshMigratedWorkspace(workspaceId: string) {
    await this.restartObserver(workspaceId, DISCARD_OBSERVER_SNAPSHOTS).catch((error: unknown) => {
      console.warn("[terminal-runtime] migration observer refresh failed", error);
      this.restoreRetries.recordFailure(workspaceId, Date.now());
      this.queueMissingObserverRetry();
    });
  }

  commitRollback(targets: readonly RollbackTarget[], verify: () => Promise<void>, signal: AbortSignal): Promise<void> {
    return this.runWorkspaceMutation(async () => {
      const fences = new Map<string, MigrationInputFence>();
      for (const { tab } of targets) {
        const key = refKey({ workspaceId: tab.workspaceId, tabId: tab.id });
        if (this.closingPaneTabKeys.has(key) || this.terminatingTabKeys.has(key)) throw new TerminalRuntimeError("conflict");
        await this.exits?.clear(tab.zellijTabName);
        fences.set(key, new MigrationInputFence(key));
      }
      this.rollbackFences = fences;
      let committed = false;
      try {
        signal.throwIfAborted();
        await verify();
        await this.store.finalizeEngineRollback(targets, () => {
          signal.throwIfAborted();
          if (this.shuttingDown) throw new TerminalRuntimeError("unavailable");
          for (const [key, fence] of fences) {
            if (this.closingPaneTabKeys.has(key) || this.terminatingTabKeys.has(key) || this.inputQueues.get(key)?.pendingBytes) {
              throw new TerminalRuntimeError("conflict");
            }
            fence.commit();
          }
        });
        committed = true;
      } finally {
        this.rollbackFences = undefined;
        for (const { tab, session, ids } of targets) {
          const key = refKey({ workspaceId: tab.workspaceId, tabId: tab.id });
          const write = committed ? (data: Uint8Array) => this.zellij.writeToPane!(session, ids.paneId, data, tab.zellijTabName) : undefined;
          const attachment = this.attachments.get(key);
          if (write && attachment) attachment.migratedWrite = write;
          fences.get(key)!.finish(write);
        }
      }
      for (const { tab } of targets) await this.disconnectMigratedViewers(refKey({ workspaceId: tab.workspaceId, tabId: tab.id }));
      for (const id of new Set(targets.map(({ tab }) => tab.workspaceId))) await this.refreshMigratedWorkspace(id);
    });
  }

  recoverEngineSource(ref: TerminalRef, expected: TerminalRuntimeTabState): Promise<void> {
    return this.runWorkspaceMutation(async () => {
      await this.store.restorePreviousBinding(ref, expected);
      await this.restartObserver(ref.workspaceId).catch((error: unknown) => {
        this.restoreRetries.fail(ref.workspaceId, error);
        this.queueMissingObserverRetry();
      });
    });
  }

  stopZellijWhenUnused(stop: () => Promise<void>): Promise<boolean> {
    return this.runWorkspaceMutation(async () => {
      const workspaces = await this.store.listRuntimeWorkspaces(true);
      if (workspaces.some((workspace) => Object.values(workspace.tabs).some((tab) => tab.previousEngine === "zellij"
        || storedTabEngine(workspace, tab) === "zellij" && tabOccupiesAdmission(tab)))) return false;
      await this.store.promoteEmptyZellijWorkspaces();
      await stop();
      return true;
    });
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.nativeDispatchLeases.close();
    clearInterval(this.sweepTimer);
    await this.workspaceMutationChain;
    await this.observerChain;
    const observerEntries = [...this.observers.entries()];
    const observerResults = await Promise.allSettled(observerEntries.map(([, observer]) => Promise.race([
      observer.close(),
      delay(this.observerCloseTimeoutMs, undefined, { ref: false }).then(() => {
        throw new Error("Terminal observer close timed out");
      }),
    ])));
    this.acceptingObserverEvents = false;
    observerResults.forEach((result, index) => {
      const entry = observerEntries[index];
      if (result.status === "fulfilled" && entry && this.observers.get(entry[0]) === entry[1]) this.observers.delete(entry[0]);
    });
    await this.flushCheckpoints();
    await Promise.all([...this.inputQueues.values()].map((queue) => queue.chain));
    await Promise.all([...this.attachments.keys()].map((key) => this.closeAttachment(key, true)));
    this.inputQueues.clear();
    this.lastInput.clear();
    this.closingPaneTabKeys.clear();
    this.untrackedPaneClosures = 0;
    const observerFailure = observerResults.find((result) => result.status === "rejected");
    if (observerFailure?.status === "rejected") throw observerFailure.reason;
  }

  async getSnapshot(ref: TerminalRef, expectedIncarnation?: string): Promise<TerminalSnapshot | undefined> {
    const parsed = TerminalRefSchema.parse(ref);
    const read = async () => {
      const snapshot = await this.store.readSnapshot(parsed);
      if (!snapshot && !expectedIncarnation) return undefined;
      const workspace = await this.store.getRuntimeWorkspace(parsed.workspaceId);
      const tab = workspace?.tabs[parsed.tabId];
      if (expectedIncarnation && (!tab || terminalTabIncarnation(tab) !== expectedIncarnation)) {
        throw new TerminalRuntimeError("not_found");
      }
      // Herdr replays its own history. A checkpoint from the old engine
      // predates the sanitized capture and must never be replayed over it.
      return tab && workspace && storedTabEngine(workspace, tab) === "herdr" ? undefined : snapshot;
    };
    return expectedIncarnation ? this.runWorkspaceMutation(read) : read();
  }

  /** Records exits zellij reports only through held panes (no pane_closed fires for them). */
  async sweepHeldPaneExits(): Promise<HeldPaneExitSweepResult> {
    const listHeldPaneExits = this.zellij.listHeldPaneExits?.bind(this.zellij);
    if (!listHeldPaneExits || this.shuttingDown) return { sessions: 0, exited: 0 };
    const now = this.store.currentTime().getTime();
    const reconcileRecorded = now - this.lastRecordedReconcile >= this.recordedReconcileMs;
    if (reconcileRecorded) this.lastRecordedReconcile = now;
    return sweepHeldPaneExits({
      reconcileRecorded,
      // One read of the state file per pass, not one per saved workspace.
      workspaces: (await this.store.listRuntimeWorkspaces()).map((workspace) => ({
        ...workspace, zellijSessionName: engineSessionName(workspace.zellijSessionName, "zellij"),
        tabs: Object.fromEntries(Object.entries(workspace.tabs).filter(([, tab]) => storedTabEngine(workspace, tab) === "zellij")),
      })),
      maxSessions: this.maxObservers,
      listHeldPaneExits,
      record: (ref, expected, exitCode) => this.recordCommandExit(ref, expected, exitCode),
      logFailed: (error) => {
        console.warn("[terminal-runtime] held-pane exit check failed", error instanceof Error ? error.name : "unknown_error");
      },
    });
  }

  /** Records the exits command tabs wrote to their exit files (spec 2706); no Zellij call. */
  async sweepRecordedExits(): Promise<{ exited: number }> {
    if (!this.exits || this.shuttingDown) return { exited: 0 };
    const records = await this.exits.read();
    if (records.length === 0) return { exited: 0 };
    const owners = new Map<string, { workspaceId: string; tabId: string; status: string; paneId: string | null }>();
    for (const workspace of await this.store.listRuntimeWorkspaces()) {
      for (const [tabId, tab] of Object.entries(workspace.tabs)) {
        if (storedTabEngine(workspace, tab) !== "zellij") continue;
        owners.set(tab.zellijTabName, { workspaceId: workspace.id, tabId, status: tab.status, paneId: tab.zellijPaneId });
      }
    }
    let exited = 0;
    for (const record of records) {
      const owner = owners.get(record.zellijTabName);
      // Its tab is still starting: the pane is not recorded yet, so keep the file for the next pass.
      if (owner && owner.status === "starting") continue;
      if (owner && owner.paneId && owner.status !== "exited" && owner.status !== "failed"
        && await this.recordCommandExit({ workspaceId: owner.workspaceId, tabId: owner.tabId },
          { zellijTabName: record.zellijTabName, paneId: owner.paneId }, record.exitCode)) exited += 1;
      await this.exits.remove(record.zellijTabName);
    }
    return { exited };
  }

  /** A command's program ended while Zellij keeps its pane: record it under the workspace lock. */
  private recordCommandExit(ref: TerminalRef, expected: { zellijTabName: string; paneId: string }, exitCode: number): Promise<boolean> {
    return this.runWorkspaceMutation(async () => {
      const workspace = await this.store.getRuntimeWorkspace(ref.workspaceId);
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab || storedTabEngine(workspace, tab) !== "zellij" || tab.nativeHost || tab.status === "exited" || tab.status === "failed" || tab.zellijTabName !== expected.zellijTabName
        || tab.zellijPaneId !== expected.paneId) return false;
      const key = refKey(ref);
      if (this.attachments.has(key)) await this.handleAttachmentExit(key, exitCode);
      else await this.store.markTabExited(ref, exitCode);
      // As on pane close: a workspace with no live tab left releases its observer slot.
      await this.restartObserver(ref.workspaceId, { discardPendingSnapshots: true, finalPaneId: expected.paneId }, tabSessionName(workspace, tab));
      return true;
    });
  }

  /** The command Zellij runs for a tab: under the exit recorder when there is one. */
  private async commandLaunch(
    ref: TerminalRef,
    zellijTabName: string,
    command: readonly string[] | undefined,
    nativeHost: boolean,
  ): Promise<{ command?: string[]; exitRecorded: boolean }> {
    if (!command?.length) return { exitRecorded: false };
    // A native tab's pane runs the host's attach helper; its host owns the tab's lifetime.
    if (!this.exits || nativeHost) {
      await this.store.markExitRecorded(ref, false);
      return { command: [...command], exitRecorded: false };
    }
    try {
      await this.exits.clear(zellijTabName);
    } catch (error: unknown) {
      // An unusable exit directory must not stop the command: it runs as before, noticed by the held-pane sweep.
      console.warn("[terminal-runtime] exit file unavailable; launching without it", error instanceof Error ? error.name : "unknown_error");
      await this.store.markExitRecorded(ref, false);
      return { command: [...command], exitRecorded: false };
    }
    // Saved before the command starts, so recovery after a stop mid-launch keeps it.
    await this.store.markExitRecorded(ref, true);
    return { command: this.exits.wrap(zellijTabName, command), exitRecorded: true };
  }

  async flushCheckpoints(): Promise<void> {
    await this.checkpointChain;
  }

  private runWorkspaceMutation<T>(operation: () => Promise<T>): Promise<T> {
    if (this.shuttingDown) return Promise.reject(new TerminalRuntimeError("unavailable"));
    const result = this.workspaceMutationChain.then(operation);
    this.workspaceMutationChain = result.then(
      () => undefined,
      (error: unknown) => {
        console.error(
          "[terminal-runtime] workspace mutation failed",
          error instanceof Error ? error.name : "unknown_error",
        );
      },
    );
    return result;
  }

  private async rollbackTabCreation(
    sessionName: string,
    ref: TerminalRef,
    zellijTabId?: number,
    recoveryCommand?: string[],
    internalName?: string,
  ): Promise<void> {
    if (recoveryCommand) {
      await this.store.restoreTabStartupIntent(ref, recoveryCommand);
      if (zellijTabId !== undefined) {
        if (!this.zellij.closeTab) throw new Error("Terminal tab rollback unavailable");
        await this.zellij.closeTab(sessionName, zellijTabId, internalName);
      }
      return;
    }
    try {
      if (zellijTabId !== undefined) {
        if (!this.zellij.closeTab) throw new Error("Terminal tab rollback unavailable");
        await this.zellij.closeTab(sessionName, zellijTabId, internalName);
      }
    } finally {
      await this.store.removeTab(ref);
    }
  }

  private async restartObserver(
    workspaceId: string,
    closeOptions: ZellijObserverCloseOptions = DISCARD_OBSERVER_SNAPSHOTS,
    onlySession?: string,
  ): Promise<void> {
    const operation = this.observerChain.then(async () => { await this.replaceObserver(workspaceId, closeOptions, onlySession); });
    this.observerChain = operation.catch((error: unknown) => {
      console.error(
        "[terminal-runtime] failed to restart workspace observer",
        error instanceof Error ? error.name : "unknown_error",
      );
    });
    await operation;
  }

  private async replaceObserver(workspaceId: string, closeOptions: ZellijObserverCloseOptions, onlySession?: string): Promise<void> {
    const workspace = await this.requireRuntimeWorkspace(workspaceId);
    const bySession = new Map<string, Map<string, TerminalRef>>();
    for (const tab of Object.values(workspace.tabs)) {
      if (tabOccupiesAdmission(tab) && tab.zellijPaneId) {
        const session = tabSessionName(workspace, tab);
        const paneRefs = bySession.get(session) ?? new Map<string, TerminalRef>();
        paneRefs.set(tab.zellijPaneId, { workspaceId: workspace.id, tabId: tab.id });
        bySession.set(session, paneRefs);
      }
    }
    const sessions = onlySession ? [onlySession] : [...new Set([...bySession.keys(),
      ...[...this.observers.keys()].filter((key) => key.startsWith(`${workspaceId}:`)).map((key) => key.split(":")[1]!)])];
    let failure: unknown;
    for (const session of sessions) {
      const key = `${workspaceId}:${session}`;
      try {
        await this.replaceSessionObserver(key, session, bySession.get(session), closeOptions);
      } catch (error) {
        if (sessions.length === 1) throw error;
        this.restoreRetries.fail(key, error);
        failure ??= error;
      }
    }
    if (failure) throw failure;
  }

  private async replaceSessionObserver(key: string, session: string, paneRefs: Map<string, TerminalRef> | undefined,
    closeOptions: ZellijObserverCloseOptions): Promise<void> {
    let existing = this.observers.get(key);
    if (!paneRefs?.size) {
      if (existing) {
        await existing.close(closeOptions);
        if (this.observers.get(key) === existing) this.observers.delete(key);
      }
      return;
    }
    let closedForCapacity: ObserverState | undefined;
    if (existing && this.observerCount() >= this.maxObservers) {
      await existing.close(closeOptions);
      if (this.observers.get(key) === existing) this.observers.delete(key);
      closedForCapacity = existing;
      existing = undefined;
    }
    if (!existing && !this.observerReservations.has(key) && this.observerCount() >= this.maxObservers) {
      throw new TerminalRuntimeError("capacity");
    }
    const observerInput = {
      paneIds: [...paneRefs.keys()],
      onEvent: (event: ZellijObserverEvent) => {
        if (!this.acceptingObserverEvents) return;
        const ref = paneRefs.get(event.paneId);
        if (!ref) return;
        if (event.type === "pane-closed") {
          const key = refKey(ref);
          const releasePaneClosure = this.reservePaneClosure(key);
          this.checkpointChain = this.checkpointChain.then(async () => {
            try {
              await this.drainTabInput(key);
              await this.retryPaneClosureCheckpoint(() => this.reconcileObservedPaneClose(ref, event.exitCode ?? null, session, event.paneId));
            } finally {
              releasePaneClosure();
            }
          }).catch((error: unknown) => {
            console.error("[terminal-runtime] failed to record terminal tab exit", error);
          });
          return;
        }
        this.checkpointChain = this.checkpointChain
          .then(async () => { await this.store.checkpointTab(ref, event, { session, paneId: event.paneId }); })
          .catch((error: unknown) => {
            console.error("[terminal-runtime] failed to checkpoint terminal tab", error);
          });
      },
    };
    if (this.shuttingDown) return;
    const subscribeObserver = async (): Promise<ZellijObserver> => {
      if (this.shuttingDown) throw new TerminalRuntimeError("unavailable");
      return sessionScoped(() => this.zellij.subscribeWorkspace(session, observerInput));
    };
    let replacement: ZellijObserver;
    try {
      replacement = await subscribeObserver();
    } catch (error) {
      if (closedForCapacity) {
        try {
          this.observers.set(key, await closedForCapacity.restore());
        } catch (restoreError) {
          this.observers.set(key, closedForCapacity);
          this.queueMissingObserverRetry();
          throw new AggregateError([error, restoreError], "Terminal observer restoration failed");
        }
      }
      throw error;
    }
    if (existing) {
      try {
        await existing.close(closeOptions);
      } catch (error) {
        try {
          await replacement.close(DISCARD_OBSERVER_SNAPSHOTS);
        } catch (replacementError) {
          existing.add(replacement, subscribeObserver);
          throw new AggregateError([error, replacementError], "Terminal observer replacement cleanup failed");
        }
        throw error;
      }
    }
    this.observers.set(key, createObserverState(replacement, subscribeObserver));
  }

  private observerCount(): number {
    return [...this.observers.values()].reduce((count, observer) => count + Math.max(1, observer.size), 0);
  }

  private queueMissingObserverRetry(): void {
    if (this.shuttingDown || this.observerRetryQueued) return;
    this.observerRetryQueued = true;
    // Reconcile on the workspace chain: native pane IDs may have disappeared
    // while the child was down. Running on observerChain would deadlock when
    // reconciliation queues its replacement observer on that same chain.
    const operation = (async () => {
      // Each failed-restore retry is queued on its own with a bounded
      // deadline, so a hung session releases the queue between workspaces
      // and cannot hold attach/create/resize for everyone else.
      await this.restoreRetries.retryDue({
        isActive: async (id) => {
          const status = (await this.store.getRuntimeWorkspace(id.split(":")[0]!))?.status;
          return status !== undefined && status !== "stopped";
        },
        reconcile: (key) => {
          const [id, session] = key.split(":");
          return this.reconcileWorkspace(id!, session);
        },
        shuttingDown: () => this.shuttingDown,
      });
      if (this.shuttingDown) return;
      await this.restoreMissingObservers();
    })();
    void operation.then(
      () => { this.observerRetryQueued = false; },
      (error: unknown) => {
        this.observerRetryQueued = false;
        console.error("[terminal-runtime] observer retry failed", error instanceof Error ? error.name : "unknown_error");
      },
    );
  }

  private async restoreMissingObservers(): Promise<void> {
    for (const [key, observer] of [...this.observers]) {
      if (this.shuttingDown) return;
      if (observer.size > 0) continue;
      try {
        const [id, session] = key.split(":");
        await this.reconcileWorkspace(id!, session, true);
      } catch (error) {
        console.error(
          "[terminal-runtime] failed to restore workspace observer",
          error instanceof Error ? error.name : "unknown_error",
        );
      }
    }
  }

  private async reconcileObservedPaneClose(ref: TerminalRef, exitCode: number | null, session: string, paneId: string): Promise<void> {
    await this.runWorkspaceMutation(async () => {
      const workspace = await this.requireRuntimeWorkspace(ref.workspaceId);
      const tab = workspace.tabs[ref.tabId];
      if (!tab || tab.previousEngine || tab.status === "exited" || tab.status === "failed"
        || tabSessionName(workspace, tab) !== session || tab.zellijPaneId !== paneId) return;
      const replacement = await this.zellij.findTabByInternalName?.(
        session,
        tab.zellijTabName,
      );
      if (replacement && !tab.nativeHost?.stopRequested) {
        await this.store.activateTab(ref, replacement);
      } else {
        const key = refKey(ref);
        if (this.attachments.has(key)) await this.handleAttachmentExit(key, exitCode);
        else await this.store.markTabExited(ref, exitCode);
      }
      await this.restartObserver(ref.workspaceId, DISCARD_OBSERVER_SNAPSHOTS, session);
    });
  }

  private reserveObserverSlot(workspaceId: string): () => void {
    if (this.observers.has(workspaceId)) return () => undefined;
    const currentReservations = this.observerReservations.get(workspaceId);
    if (currentReservations !== undefined) {
      this.observerReservations.set(workspaceId, currentReservations + 1);
    } else {
      if (this.observerCount() + this.observerReservations.size >= this.maxObservers) {
        throw new TerminalRuntimeError("capacity");
      }
      this.observerReservations.set(workspaceId, 1);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const reservations = this.observerReservations.get(workspaceId);
      if (reservations === undefined || reservations <= 1) this.observerReservations.delete(workspaceId);
      else this.observerReservations.set(workspaceId, reservations - 1);
    };
  }

  private async enqueueWrite(
    ref: TerminalRef,
    dataInput: string | Uint8Array,
    writer: (data: Uint8Array) => Promise<void>,
    followMigration = false,
  ): Promise<void> {
    if (this.shuttingDown) throw new TerminalRuntimeError("unavailable");
    if (this.deletingWorkspaceId === ref.workspaceId) {
      throw new TerminalRuntimeError("conflict", "Terminal workspace deletion in progress");
    }
    const data = typeof dataInput === "string"
      ? new TextEncoder().encode(z.string().min(1).max(64 * 1024).parse(dataInput))
      : Uint8Array.from(dataInput);
    if (data.byteLength < 1 || data.byteLength > 64 * 1024) {
      throw new TerminalRuntimeError("invalid_request");
    }
    const key = refKey(ref);
    this.assertTabAcceptsInput(key);
    if (this.attachments.get(key)?.inputFenced) throw new TerminalRuntimeError("unavailable");
    let queue = this.inputQueues.get(key);
    if (!queue) {
      if (this.inputQueues.size >= this.maxAttachments * 2) {
        const idle = [...this.inputQueues.entries()]
          .filter(([, candidate]) => candidate.pendingBytes === 0)
          .sort((left, right) => left[1].lastTouched - right[1].lastTouched)[0];
        if (!idle) throw new TerminalRuntimeError("capacity");
        this.inputQueues.delete(idle[0]);
      }
      queue = { chain: Promise.resolve(), pendingBytes: 0, lastTouched: Date.now() };
      this.inputQueues.set(key, queue);
    }
    if (queue.pendingBytes + data.byteLength > this.maxPendingInputBytes) {
      throw new TerminalRuntimeError("capacity");
    }
    const now = this.store.currentTime().getTime();
    if (this.lastInput.size >= this.maxTabsTotal * 2 && !this.lastInput.has(key)) {
      for (const [ref, at] of this.lastInput) if (now - at >= 60_000) this.lastInput.delete(ref);
    }
    if (this.lastInput.size < this.maxTabsTotal * 2 || this.lastInput.has(key)) this.lastInput.set(key, now);
    else this.untrackedInputAt = now;
    const fence = this.rollbackFences?.get(key) ?? this.migrationFence;
    const writeToDestination = fence?.key === key ? fence.hold(data.byteLength, writer, followMigration) : writer;
    queue.pendingBytes += data.byteLength;
    queue.lastTouched = Date.now();
    const write = queue.chain.then(() => {
      // Admission gates are checked before the write joins this queue. Once
      // admitted, the write must drain before termination, deletion, or
      // shutdown closes the underlying runtime resource.
      return writeToDestination(data);
    });
    queue.chain = write.catch((error: unknown) => {
      console.error(
        "[terminal-runtime] serialized input write failed",
        error instanceof Error ? error.name : "unknown_error",
      );
    }).finally(() => {
      queue!.pendingBytes -= data.byteLength;
      queue!.lastTouched = Date.now();
    });
    await write;
  }

  private assertTabAcceptsInput(key: string): void {
    if (this.terminatingTabKeys.has(key)) {
      throw new TerminalRuntimeError("conflict", "Terminal tab termination in progress");
    }
    if (this.closingPaneTabKeys.has(key) || this.untrackedPaneClosures > 0) {
      throw new TerminalRuntimeError("conflict", "Terminal tab closure in progress");
    }
  }

  private reservePaneClosure(key: string): () => void {
    let released = false;
    const releaseOnce = (release: () => void) => () => {
      if (released) return;
      released = true;
      release();
    };
    const existing = this.closingPaneTabKeys.get(key);
    if (existing !== undefined) {
      this.closingPaneTabKeys.set(key, existing + 1);
      return releaseOnce(() => this.releasePaneClosure(key));
    }
    if (this.closingPaneTabKeys.size < this.maxAttachments * 2) {
      this.closingPaneTabKeys.set(key, 1);
      return releaseOnce(() => this.releasePaneClosure(key));
    }
    this.untrackedPaneClosures += 1;
    return releaseOnce(() => { this.untrackedPaneClosures -= 1; });
  }

  private releasePaneClosure(key: string): void {
    const count = this.closingPaneTabKeys.get(key);
    if (count === undefined) return;
    if (count === 1) this.closingPaneTabKeys.delete(key);
    else this.closingPaneTabKeys.set(key, count - 1);
  }

  /** With admission closed, the existing queue alone can still write to this exact pane incarnation. */
  private async fenceNativeInput(ref: TerminalRef, tab: TerminalRuntimeTabState): Promise<void> {
    if (!tab.nativeHost) return;
    const key = refKey(ref);
    const attachment = this.attachments.get(key);
    if (attachment) attachment.inputFenced = true;
    if (tab.nativeHost.stopRequested) return;
    const queue = this.inputQueues.get(key);
    if (queue && (tab.status === "running" || tab.status === "idle"))
      queue.nativeDrainIncarnation = terminalTabIncarnation(tab);
    await this.store.fenceNativeHost(ref);
  }

  private async drainWorkspaceInput(workspaceId: string): Promise<void> {
    const prefix = `${workspaceId}:`;
    const queues = [...this.inputQueues.entries()]
      .filter(([key]) => key.startsWith(prefix));
    await Promise.all(queues.map(([, queue]) => queue.chain));
    for (const [key, queue] of queues) {
      if (queue.pendingBytes === 0 && this.inputQueues.get(key) === queue) {
        this.inputQueues.delete(key);
      }
    }
  }

  private async drainTabInput(key: string): Promise<void> {
    const queue = this.inputQueues.get(key);
    if (!queue) return;
    await queue.chain;
    if (queue.pendingBytes === 0 && this.inputQueues.get(key) === queue) {
      this.inputQueues.delete(key);
    }
  }

  private async broadcast(key: string, data: Uint8Array): Promise<void> {
    const attachment = this.attachments.get(key);
    if (!attachment) return;
    const failed: ViewerState[] = [];
    for (const viewer of attachment.viewers.values()) {
      try {
        await viewer.send(data);
      } catch (error) {
        console.error(
          "[terminal-runtime] viewer output send failed",
          error instanceof Error ? error.name : "unknown_error",
        );
        failed.push(viewer);
      }
    }
    for (const viewer of failed) {
      viewer.disposeOutput();
      if (attachment.viewers.get(viewer.id) === viewer) attachment.viewers.delete(viewer.id);
    }
    if (attachment.viewers.size === 0) await this.closeAttachment(key);
  }

  private async closeAttachment(key: string, force = false): Promise<void> {
    const attachment = this.attachments.get(key);
    if (!attachment) return;
    const releasePaneClosure = this.reservePaneClosure(key);
    try {
      await this.drainTabInput(key);
      if (this.attachments.get(key) !== attachment) return;
      if (!force && attachment.viewers.size > 0) return;
      this.attachments.delete(key);
      for (const viewer of attachment.viewers.values()) viewer.disposeOutput();
      attachment.viewers.clear();
      await attachment.handle.close();
    } finally {
      releasePaneClosure();
    }
  }

  private async handleAttachmentExit(key: string, exitCode: number | null): Promise<void> {
    const attachment = this.attachments.get(key);
    if (!attachment) return;
    await this.drainTabInput(key);
    const viewers = [...attachment.viewers.values()];
    let closeFailure: unknown;
    try { await this.closeAttachment(key, true); }
    catch (error: unknown) { closeFailure = error; }
    let persistenceFailure: unknown;
    if ((await this.store.getTab(attachment.ref))?.nativeHost) exitCode = null;
    try {
      await this.retryPaneClosureCheckpoint(() => this.store.markTabExited(attachment.ref, exitCode));
    }
    catch (error: unknown) { persistenceFailure = error; }
    for (const viewer of viewers) {
      try { await viewer.onExit?.(exitCode); }
      catch (error) { console.error("[terminal-runtime] terminal exit delivery failed", error); }
    }
    if (persistenceFailure) throw persistenceFailure;
    if (closeFailure) throw closeFailure;
  }

  private async retryPaneClosureCheckpoint(operation: () => Promise<unknown>): Promise<void> {
    try {
      await operation();
    } catch (error: unknown) {
      console.warn(
        "[terminal-runtime] retrying terminal pane closure checkpoint",
        error instanceof Error ? error.name : "unknown_error",
      );
      await operation();
    }
  }

  private async sweepStaleViewers(now = Date.now()): Promise<void> {
    for (const [key, attachment] of this.attachments) {
      for (const [viewerId, viewer] of attachment.viewers) {
        if (now - viewer.lastTouched > this.viewerTtlMs) {
          viewer.disposeOutput();
          attachment.viewers.delete(viewerId);
          try { await viewer.onDisconnect?.(); }
          catch (error: unknown) {
            console.error("[terminal-runtime] stale viewer disconnect failed", error instanceof Error ? error.name : "unknown_error");
          }
        }
      }
      if (attachment.viewers.size === 0) await this.closeAttachment(key);
    }
  }

  private async requireRuntimeWorkspace(workspaceId: string): Promise<TerminalRuntimeWorkspaceState> {
    const workspace = await this.store.getRuntimeWorkspace(workspaceId);
    if (!workspace) throw new TerminalRuntimeError("not_found");
    return workspace;
  }
}

function createObserverState(
  initialObserver: ZellijObserver,
  initialRestore: () => Promise<ZellijObserver>,
): ObserverState {
  const observers = new Set([initialObserver]);
  let restoreObserver = initialRestore;
  return {
    get size() { return [...observers].filter((observer) => !observer.closed).length; },
    add: (observer, restore) => {
      observers.add(observer);
      restoreObserver = restore;
    },
    restore: async () => createObserverState(await restoreObserver(), restoreObserver),
    close: async (options) => {
      const current = [...observers];
      const results = await Promise.allSettled(current.map((observer) => observer.close(options)));
      for (const [index, result] of results.entries()) {
        if (result.status === "fulfilled") observers.delete(current[index]!);
      }
      const failure = results.find((result) => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
    },
  };
}

function refKey(ref: TerminalRef): string {
  return `${ref.workspaceId}:${ref.tabId}`;
}
