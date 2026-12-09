import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  ProjectIdSchema,
  SafeDisplayStringSchema,
  TerminalGridSizeSchema,
  TerminalRefSchema,
  TerminalTabIdSchema,
  TerminalTabSchema,
  TerminalWorkspaceIdSchema,
  TerminalWorkspaceSchema,
  type TerminalRef,
  type TerminalTab,
  type TerminalWorkspace,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import { TerminalRuntimeError } from "./errors.js";
import {
  LAUNCH_FACT_KEYS, launchFactsKey, readLaunchFacts, serializeLaunchFacts, type LaunchFacts,
} from "./launch-facts.js";
import { terminalTabIncarnation } from "./incarnation.js";
import { TerminalEndedTabArchiveInputSchema, type TerminalEndedTabArchiveInput } from "./terminal-ended-tab-archive.js";
import {
  MAX_TERMINAL_SNAPSHOT_ANSI_BYTES,
  MAX_TERMINAL_SNAPSHOT_BYTES,
} from "./limits.js";

const MAX_STATE_BYTES = 16 * 1024 * 1024;
const MAX_METADATA_REVISIONS = 10_000;

function refKey(ref: TerminalRef): string {
  return `${ref.workspaceId}:${ref.tabId}`;
}
const DEFAULT_SIZE = { cols: 120, rows: 36 } as const;
const StartupCommandSchema = z.array(z.string().min(1).max(4096)).max(128);
const InternalTabSchema = TerminalTabSchema.omit({}).extend({
  zellijTabName: z.string().regex(/^matrix-tab-[0-9a-f]{32}$/),
  zellijTabId: z.number().int().min(0).nullable(),
  zellijPaneId: z.string().regex(/^terminal_[0-9]+$/).nullable(),
  // When the tab got its current pane. Optional so older state stays readable.
  zellijPaneAssignedAt: z.string().datetime({ offset: true }).optional(),
  migrationKey: z.string().min(1).max(256).optional(),
  // Present, including an empty array for a plain shell, until activation.
  // Optional only so state written before startup-intent persistence remains readable.
  startupCommand: StartupCommandSchema.optional(),
  // Whether the current pane runs a command, which Zellij keeps open after it
  // exits (a shell's exit closes its pane). Set at activation; absent in older
  // state, where the tab is treated as possibly held. Saved in the launch
  // facts file, never in this one (see launch-facts.ts); read here only from
  // state an earlier build of spec 2706 wrote.
  heldOnExit: z.boolean().optional(),
  // The command was launched to write its exit code to an exit file (spec
  // 2706), so the held-pane sweep asks Zellij about it only now and then. A
  // launch fact, kept like heldOnExit in the launch facts file.
  exitRecorded: z.boolean().optional(),
}).strict();
const InternalWorkspaceBaseSchema = z.object({
  id: TerminalWorkspaceIdSchema,
  zellijSessionName: z.string().regex(/^matrix-w-[0-9a-f]{32}$/),
  canonicalSize: TerminalGridSizeSchema,
  status: z.enum(["maintenance", "starting", "running", "degraded", "stopped"]),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
  tabs: z.record(TerminalTabIdSchema, InternalTabSchema),
});
const InternalWorkspaceSchema = z.discriminatedUnion("scope", [
  InternalWorkspaceBaseSchema.extend({ scope: z.literal("main") }).strict(),
  InternalWorkspaceBaseSchema.extend({ scope: z.literal("project"), projectId: ProjectIdSchema }).strict(),
]);
const StateSchema = z.object({
  schemaVersion: z.literal(2),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  workspaces: z.record(TerminalWorkspaceIdSchema, InternalWorkspaceSchema),
}).strict();
const SnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  terminalRef: TerminalRefSchema,
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  presentationRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  ansi: z.string().max(MAX_TERMINAL_SNAPSHOT_ANSI_BYTES),
  viewport: z.array(z.string().max(16_384)).max(200),
  scrollback: z.array(z.string().max(16_384)).max(100_000),
  updatedAt: z.string().datetime({ offset: true }),
}).strict();

type State = z.infer<typeof StateSchema>;
type InternalWorkspace = z.infer<typeof InternalWorkspaceSchema>;
type InternalTab = z.infer<typeof InternalTabSchema>;
export type TerminalRuntimeWorkspaceState = InternalWorkspace;
export type TerminalRuntimeTabState = InternalTab;
export type TerminalSnapshot = z.infer<typeof SnapshotSchema>;

export class TerminalStateCorruptError extends Error {
  constructor() {
    super("Terminal workspace state is corrupt");
    this.name = "TerminalStateCorruptError";
  }
}

export interface TerminalWorkspaceStoreOptions {
  homePath: string;
  statePath?: string;
  now?: () => Date;
}

export class TerminalWorkspaceStore {
  private readonly statePath: string;
  private readonly snapshotDirectory: string;
  private readonly launchFactsPath: string;
  private readonly now: () => Date;
  private writes: Promise<void> = Promise.resolve();
  /** The launch facts file as last written, so unchanged facts are not rewritten. */
  private writtenLaunchFacts: string | null = null;
  /**
   * Each tab's revision as of its last name or ui-state change. Output
   * checkpoints advance a busy tab's revision several times a second, so a
   * metadata edit conflicts only when it was read before the last metadata
   * change. Kept in memory, not in the state file, whose strict schema the
   * previous runtime reads after a host-bundle rollback. A tab first seen by
   * this process starts at its current revision, so a revision read before a
   * restart conflicts.
   */
  private readonly metadataRevisions = new Map<string, number>();

  constructor(options: TerminalWorkspaceStoreOptions) {
    this.statePath = options.statePath ?? join(options.homePath, "system", "terminal-workspaces.json");
    this.snapshotDirectory = join(dirname(this.statePath), "terminal-workspaces", "scrollback");
    this.launchFactsPath = join(dirname(this.statePath), "terminal-workspaces", "launch-facts.json");
    this.now = options.now ?? (() => new Date());
  }

  async ensureWorkspace(input: { projectId?: string } = {}): Promise<TerminalWorkspace> {
    const projectId = input.projectId === undefined ? undefined : ProjectIdSchema.parse(input.projectId);
    return this.mutate((state) => {
      const existing = Object.values(state.workspaces).find((workspace) => projectId === undefined
        ? workspace.scope === "main"
        : workspace.scope === "project" && workspace.projectId === projectId);
      if (existing) return this.toPublicWorkspace(existing);

      const id = workspaceId();
      const now = this.now().toISOString();
      const workspace: InternalWorkspace = projectId === undefined
        ? {
            id,
            scope: "main",
            zellijSessionName: zellijWorkspaceName(),
            canonicalSize: DEFAULT_SIZE,
            status: "starting",
            revision: 0,
            createdAt: now,
            updatedAt: now,
            tabs: {},
          }
        : {
            id,
            scope: "project",
            projectId,
            zellijSessionName: zellijWorkspaceName(),
            canonicalSize: DEFAULT_SIZE,
            status: "starting",
            revision: 0,
            createdAt: now,
            updatedAt: now,
            tabs: {},
          };
      state.workspaces[id] = workspace;
      state.revision += 1;
      return this.toPublicWorkspace(workspace);
    });
  }

  async createTab(workspaceIdInput: string, input: {
    tabId?: string;
    name: string;
    cwd: string;
    accessScope?: TerminalTab["accessScope"];
    nativeHost?: TerminalTab["nativeHost"];
    command?: string[];
    agent?: TerminalTab["agent"];
    git?: TerminalTab["git"];
  }): Promise<TerminalTab> {
    const targetWorkspaceId = TerminalWorkspaceIdSchema.parse(workspaceIdInput);
    const requestedTabId = input.tabId ? TerminalTabIdSchema.parse(input.tabId) : undefined;
    const name = SafeDisplayStringSchema.parse(input.name);
    const startupCommand = input.command === undefined ? [] : StartupCommandSchema.min(1).parse(input.command);
    const now = this.now().toISOString();
    return this.mutate((state) => {
      const workspace = state.workspaces[targetWorkspaceId];
      if (!workspace) throw new TerminalRuntimeError("not_found");
      const id = requestedTabId ?? tabId();
      const existing = workspace.tabs[id];
      if (existing) return this.toPublicTab(existing);
      const tab = InternalTabSchema.parse({
        id,
        workspaceId: targetWorkspaceId,
        name,
        cwd: input.cwd,
        status: "starting",
        revision: 0,
        order: Object.keys(workspace.tabs).length,
        accessScope: input.accessScope ?? "owner",
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.nativeHost ? { nativeHost: input.nativeHost } : {}),
        ...(input.git ? { git: input.git } : {}),
        createdAt: now,
        updatedAt: now,
        zellijTabName: zellijTabName(),
        zellijTabId: null,
        zellijPaneId: null,
        startupCommand,
      });
      workspace.tabs[id] = tab;
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
      return this.toPublicTab(tab);
    });
  }

  async createMigratedTab(workspaceIdInput: string, input: {
    migrationKey: string;
    name: string;
    cwd: string;
    createdAt?: string;
    uiState?: TerminalTab["uiState"];
    agent?: TerminalTab["agent"];
  }): Promise<TerminalTab> {
    const targetWorkspaceId = TerminalWorkspaceIdSchema.parse(workspaceIdInput);
    const migrationKey = z.string().min(1).max(256).parse(input.migrationKey);
    const name = SafeDisplayStringSchema.parse(input.name);
    return this.mutate((state) => {
      const workspace = state.workspaces[targetWorkspaceId];
      if (!workspace) throw new TerminalRuntimeError("not_found");
      const existing = Object.values(workspace.tabs).find((tab) => tab.migrationKey === migrationKey);
      if (existing) return this.toPublicTab(existing);
      const id = tabId();
      const now = this.now().toISOString();
      const tab = InternalTabSchema.parse({
        id,
        workspaceId: targetWorkspaceId,
        name,
        cwd: input.cwd,
        status: "starting",
        revision: 0,
        order: Object.keys(workspace.tabs).length,
        accessScope: "legacy",
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.uiState ? { uiState: input.uiState } : {}),
        createdAt: input.createdAt ?? now,
        updatedAt: now,
        zellijTabName: zellijTabName(),
        zellijTabId: null,
        zellijPaneId: null,
        migrationKey,
      });
      workspace.tabs[id] = tab;
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
      return this.toPublicTab(tab);
    });
  }

  async getTab(refInput: TerminalRef): Promise<TerminalTab | undefined> {
    const ref = TerminalRefSchema.parse(refInput);
    const state = await this.load();
    const tab = state.workspaces[ref.workspaceId]?.tabs[ref.tabId];
    return tab ? this.toPublicTab(tab) : undefined;
  }

  async listWorkspaces(): Promise<TerminalWorkspace[]> {
    const state = await this.load();
    return Object.values(state.workspaces)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map((workspace) => this.toPublicWorkspace(workspace));
  }

  /** Every workspace's runtime state from one read of the state file. */
  async listRuntimeWorkspaces(): Promise<InternalWorkspace[]> {
    const state = await this.load();
    return Object.values(state.workspaces)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map((workspace) => structuredClone(workspace));
  }

  async getRuntimeWorkspace(workspaceIdInput: string): Promise<InternalWorkspace | undefined> {
    const targetWorkspaceId = TerminalWorkspaceIdSchema.parse(workspaceIdInput);
    const workspace = (await this.load()).workspaces[targetWorkspaceId];
    return workspace ? structuredClone(workspace) : undefined;
  }

  /** The store's clock, for callers that mark a boundary before a later write. */
  currentTime(): Date {
    return this.now();
  }

  /**
   * `launchedAt` is when the runtime started the pane's command, read from
   * `currentTime()` before the adapter call; without it the activation time is used.
   */
  async activateTab(
    refInput: TerminalRef,
    runtimeIds: { tabId: number; paneId: string; launchedAt?: Date; exitRecorded?: boolean },
  ): Promise<TerminalTab> {
    const ref = TerminalRefSchema.parse(refInput);
    const zellijTabId = z.number().int().min(0).parse(runtimeIds.tabId);
    const zellijPaneId = z.string().regex(/^terminal_[0-9]+$/).parse(runtimeIds.paneId);
    const now = this.now().toISOString();
    const paneAssignedAt = runtimeIds.launchedAt ? z.date().parse(runtimeIds.launchedAt).toISOString() : now;
    return this.mutate((state) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      tab.zellijTabId = zellijTabId;
      // Re-activating the same pane (startup reconcile, ensure) keeps its time, so
      // its earlier status reports stay valid; a different pane is a new program,
      // timed from its launch so reports made while the adapter names it count.
      // A tab from older state keeps no time until its pane changes.
      if (tab.zellijPaneId !== zellijPaneId) tab.zellijPaneAssignedAt = paneAssignedAt;
      tab.zellijPaneId = zellijPaneId;
      if (tab.startupCommand !== undefined) {
        tab.heldOnExit = tab.startupCommand.length > 0;
        // Recovery finds the pane without knowing how it was launched; the
        // choice saved before launch (markExitRecorded) then stands.
        tab.exitRecorded = runtimeIds.exitRecorded ?? tab.exitRecorded === true;
      }
      delete tab.startupCommand;
      tab.status = tab.nativeHost?.dispatchPending ? "unavailable" : "running";
      if (tab.nativeHost?.dispatchPending) tab.exitCode = null;
      tab.revision += 1;
      tab.updatedAt = now;
      workspace.status = "running";
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
      return this.toPublicTab(tab);
    });
  }

  async restoreTabStartupIntent(refInput: TerminalRef, commandInput: string[]): Promise<TerminalTab> {
    const ref = TerminalRefSchema.parse(refInput);
    const startupCommand = StartupCommandSchema.parse(commandInput);
    const now = this.now().toISOString();
    return this.mutate((state) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      tab.zellijTabId = null;
      tab.zellijPaneId = null;
      delete tab.zellijPaneAssignedAt;
      tab.startupCommand = startupCommand;
      tab.status = "starting";
      delete tab.exitCode;
      tab.revision += 1;
      tab.updatedAt = now;
      workspace.status = Object.values(workspace.tabs).some((candidate) => candidate.status === "running")
        ? "running"
        : "starting";
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
      return this.toPublicTab(tab);
    });
  }

  async removeTab(refInput: TerminalRef): Promise<void> {
    const ref = TerminalRefSchema.parse(refInput);
    const now = this.now().toISOString();
    await this.mutate((state, metadataChanged) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      delete workspace.tabs[ref.tabId];
      metadataChanged(ref, null);
      Object.values(workspace.tabs)
        .sort((left, right) => left.order - right.order)
        .forEach((remaining, order) => { remaining.order = order; });
      workspace.status = Object.values(workspace.tabs)
        .some((remaining) => remaining.status !== "exited" && remaining.status !== "failed")
        ? "running"
        : "starting";
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
    });
    await rm(this.snapshotPath(ref.tabId), { force: true });
  }

  async checkpointTab(refInput: TerminalRef, input: {
    ansi: string;
    viewport: string[];
    scrollback: string[];
  }): Promise<TerminalSnapshot> {
    const ref = TerminalRefSchema.parse(refInput);
    return this.mutate(async (state) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      const previous = await this.readSnapshot(ref);
      const now = this.now().toISOString();
      tab.revision = Math.max(tab.revision, previous?.revision ?? 0) + 1;
      tab.updatedAt = now;
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
      const snapshot = SnapshotSchema.parse({
        schemaVersion: 1,
        terminalRef: ref,
        revision: tab.revision,
        presentationRevision: previous?.presentationRevision ?? 0,
        seq: (previous?.seq ?? -1) + 1,
        ansi: input.ansi,
        viewport: input.viewport,
        scrollback: input.scrollback,
        updatedAt: now,
      });
      await this.persistSnapshot(snapshot);
      return snapshot;
    });
  }

  async importSnapshot(refInput: TerminalRef, input: {
    ansi: string;
    viewport: string[];
    scrollback: string[];
    seq: number;
  }): Promise<TerminalSnapshot> {
    const ref = TerminalRefSchema.parse(refInput);
    const seq = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(input.seq);
    return this.mutate(async (state) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      const previous = await this.readSnapshot(ref);
      if (
        previous?.seq === seq &&
        previous.ansi === input.ansi &&
        JSON.stringify(previous.viewport) === JSON.stringify(input.viewport) &&
        JSON.stringify(previous.scrollback) === JSON.stringify(input.scrollback)
      ) {
        return previous;
      }
      const now = this.now().toISOString();
      tab.revision = Math.max(tab.revision, previous?.revision ?? 0) + 1;
      tab.updatedAt = now;
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
      const snapshot = SnapshotSchema.parse({
        schemaVersion: 1,
        terminalRef: ref,
        revision: tab.revision,
        presentationRevision: (previous?.presentationRevision ?? 0) + 1,
        seq,
        ansi: input.ansi,
        viewport: input.viewport,
        scrollback: input.scrollback,
        updatedAt: now,
      });
      await this.persistSnapshot(snapshot);
      return snapshot;
    });
  }

  async archiveEndedTab(refInput: TerminalRef, inputRaw: TerminalEndedTabArchiveInput): Promise<TerminalTab> {
    const ref = TerminalRefSchema.parse(refInput);
    const input = TerminalEndedTabArchiveInputSchema.parse(inputRaw);
    return this.mutate((state, metadataChanged) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      if (tab.agent?.providerId !== input.providerId) throw new TerminalRuntimeError("unavailable");
      if (tab.name !== input.expectedName || tab.revision !== input.baseRevision
        || terminalTabIncarnation(tab) !== input.expectedIncarnation) throw new TerminalRuntimeError("conflict");
      if (Object.values(state.workspaces).some((candidate) => Object.values(candidate.tabs).some((other) =>
        other.name === input.name && (candidate.id !== ref.workspaceId || other.id !== ref.tabId)))) {
        throw new TerminalRuntimeError("conflict");
      }
      tab.name = input.name;
      tab.revision += 1;
      metadataChanged(ref, tab.revision);
      tab.updatedAt = this.now().toISOString();
      workspace.revision += 1;
      workspace.updatedAt = tab.updatedAt;
      state.revision += 1;
      return this.toPublicTab(tab);
    });
  }

  async renameTab(refInput: TerminalRef, input: { name: string; baseRevision: number }): Promise<TerminalTab> {
    const ref = TerminalRefSchema.parse(refInput);
    const name = SafeDisplayStringSchema.parse(input.name);
    const baseRevision = z.number().int().min(0).parse(input.baseRevision);
    const now = this.now().toISOString();
    return this.mutate((state, metadataChanged) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      this.assertMetadataBase(ref, tab, baseRevision);
      tab.name = name;
      tab.revision += 1;
      metadataChanged(ref, tab.revision);
      tab.updatedAt = now;
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
      return this.toPublicTab(tab);
    });
  }

  async reorderTabs(workspaceIdInput: string, input: { tabIds: string[]; baseRevision: number }): Promise<TerminalWorkspace> {
    const workspaceId = TerminalWorkspaceIdSchema.parse(workspaceIdInput);
    const tabIds = z.array(TerminalTabIdSchema).max(10_000).parse(input.tabIds);
    const baseRevision = z.number().int().min(0).parse(input.baseRevision);
    const now = this.now().toISOString();
    return this.mutate((state) => {
      const workspace = state.workspaces[workspaceId];
      if (!workspace) throw new TerminalRuntimeError("not_found");
      if (workspace.revision !== baseRevision) throw new TerminalRuntimeError("conflict");
      const existingIds = Object.keys(workspace.tabs);
      if (new Set(tabIds).size !== tabIds.length || tabIds.length !== existingIds.length ||
          existingIds.some((id) => !tabIds.includes(id))) {
        throw new TerminalRuntimeError("invalid_request");
      }
      tabIds.forEach((id, order) => { workspace.tabs[id]!.order = order; });
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
      return this.toPublicWorkspace(workspace);
    });
  }

  async updateTabUiState(refInput: TerminalRef, input: {
    placement?: "active" | "background";
    lastSeenSeq?: number | null;
    pinned?: boolean;
    baseRevision: number;
  }): Promise<TerminalTab> {
    const ref = TerminalRefSchema.parse(refInput);
    const baseRevision = z.number().int().min(0).parse(input.baseRevision);
    const now = this.now().toISOString();
    return this.mutate((state, metadataChanged) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      this.assertMetadataBase(ref, tab, baseRevision);
      tab.uiState = {
        placement: input.placement ?? tab.uiState?.placement ?? "active",
        lastSeenSeq: input.lastSeenSeq === undefined ? tab.uiState?.lastSeenSeq ?? null : input.lastSeenSeq,
        pinned: input.pinned ?? tab.uiState?.pinned ?? false,
        ...(tab.uiState?.layoutName ? { layoutName: tab.uiState.layoutName } : {}),
        ...(tab.uiState?.legacyTabs ? { legacyTabs: tab.uiState.legacyTabs } : {}),
      };
      tab.revision += 1;
      metadataChanged(ref, tab.revision);
      tab.updatedAt = now;
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
      return this.toPublicTab(tab);
    });
  }

  /** Finalize only the exact pre-dispatch canonical reservation. No source authority. */
  async completeNativeDispatch(ref: TerminalRef, expectedIncarnation: string, expected: NonNullable<TerminalTab["nativeHost"]>, outcome: "never-dispatched" | "settled" | "uncertain"): Promise<TerminalTab> {
    return this.mutate(state => {
      const workspace = state.workspaces[ref.workspaceId], tab = workspace?.tabs[ref.tabId];
      if (!tab || !workspace || terminalTabIncarnation(tab) !== expectedIncarnation
        || tab.nativeHost?.path !== expected.path || tab.nativeHost.generation !== expected.generation) throw new TerminalRuntimeError("conflict");
      if (outcome === "never-dispatched") {
        // Only the reserving producer can supply this trusted pre-spawn outcome.
        delete tab.nativeHost; delete tab.startupCommand; tab.status = "failed"; tab.exitCode = null;
      } else if (outcome === "settled") delete tab.nativeHost.dispatchPending;
      else { tab.status = "unavailable"; tab.exitCode = null; }
      tab.revision++; tab.updatedAt = this.now().toISOString(); workspace.revision++; workspace.updatedAt = tab.updatedAt; state.revision++;
      return this.toPublicTab(tab);
    });
  }

  /** Fence source eligibility durably before requesting native workload stop. */
  async fenceNativeHost(refInput: TerminalRef, managerStopped = false): Promise<TerminalTab> {
    const ref = TerminalRefSchema.parse(refInput), now = this.now().toISOString();
    return this.mutate(state => {
      const workspace = state.workspaces[ref.workspaceId], tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab?.nativeHost) throw new TerminalRuntimeError("not_found");
      tab.nativeHost = { ...tab.nativeHost, stopRequested: true, ...(managerStopped ? { managerStopped: true } : {}) };
      tab.status = "unavailable"; tab.exitCode = null; tab.revision++; tab.updatedAt = now;
      workspace.revision++; workspace.updatedAt = now; state.revision++;
      return this.toPublicTab(tab);
    });
  }

  /**
   * Saves, before a starting tab's command is launched, that the command writes
   * its own exit file, so a service stopped mid-launch recovers the tab without
   * falling back to the `list-panes` sweep.
   */
  async markExitRecorded(refInput: TerminalRef, exitRecorded: boolean): Promise<void> {
    const ref = TerminalRefSchema.parse(refInput);
    await this.mutate((state) => {
      const tab = state.workspaces[ref.workspaceId]?.tabs[ref.tabId];
      if (!tab) throw new TerminalRuntimeError("not_found");
      if (tab.exitRecorded === exitRecorded) return;
      tab.exitRecorded = exitRecorded;
      state.revision += 1;
    });
  }

  async markTabExited(refInput: TerminalRef, exitCode: number | null = null): Promise<TerminalTab> {
    const ref = TerminalRefSchema.parse(refInput);
    const now = this.now().toISOString();
    return this.mutate((state) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      if (tab.nativeHost) exitCode = null;
      if (tab.status === (tab.nativeHost ? "unavailable" : "exited") && tab.exitCode === exitCode) return this.toPublicTab(tab);
      tab.status = tab.nativeHost ? "unavailable" : "exited";
      tab.exitCode = exitCode;
      tab.revision += 1;
      tab.updatedAt = now;
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
      return this.toPublicTab(tab);
    });
  }

  async updateCanonicalSize(workspaceIdInput: string, sizeInput: { cols: number; rows: number }): Promise<TerminalWorkspace> {
    const workspaceId = TerminalWorkspaceIdSchema.parse(workspaceIdInput);
    const size = TerminalGridSizeSchema.parse(sizeInput);
    const now = this.now().toISOString();
    return this.mutate((state) => {
      const workspace = state.workspaces[workspaceId];
      if (!workspace) throw new TerminalRuntimeError("not_found");
      workspace.canonicalSize = size;
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
      return this.toPublicWorkspace(workspace);
    });
  }

  async removeWorkspace(workspaceIdInput: string): Promise<TerminalRuntimeWorkspaceState> {
    const workspaceId = TerminalWorkspaceIdSchema.parse(workspaceIdInput);
    const workspace = await this.mutate((state) => {
      const existing = state.workspaces[workspaceId];
      if (!existing) throw new TerminalRuntimeError("not_found");
      delete state.workspaces[workspaceId];
      state.revision += 1;
      return structuredClone(existing);
    });
    await Promise.all(Object.keys(workspace.tabs).map((id) => rm(this.snapshotPath(id), { force: true })));
    return workspace;
  }

  async readSnapshot(refInput: TerminalRef): Promise<TerminalSnapshot | undefined> {
    const ref = TerminalRefSchema.parse(refInput);
    const path = this.snapshotPath(ref.tabId);
    try {
      const entry = await lstat(path);
      if (!entry.isFile() || entry.isSymbolicLink() || entry.size > MAX_TERMINAL_SNAPSHOT_BYTES) {
        throw new TerminalStateCorruptError();
      }
      const snapshot = SnapshotSchema.parse(JSON.parse(await readFile(path, "utf8")));
      if (snapshot.terminalRef.workspaceId !== ref.workspaceId) throw new TerminalStateCorruptError();
      return snapshot;
    } catch (error) {
      if (isMissing(error)) return undefined;
      if (error instanceof TerminalStateCorruptError) throw error;
      throw new TerminalStateCorruptError();
    }
  }

  /**
   * `metadataChanged` records a tab's new metadata revision (null: removed) once the state file is saved.
   * If saving fails, the file may or may not hold the change, so those tabs' records are dropped and the
   * next load seeds them from whatever the file holds.
   */
  private async mutate<T>(operation: (
    state: State,
    metadataChanged: (ref: TerminalRef, revision: number | null) => void,
  ) => T | Promise<T>): Promise<T> {
    let resolveResult!: (value: T | PromiseLike<T>) => void;
    let rejectResult!: (reason?: unknown) => void;
    const result = new Promise<T>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    this.writes = this.writes.then(async () => {
      try {
        const state = await this.load();
        const changed: Array<{ ref: TerminalRef; revision: number | null }> = [];
        const value = await operation(state, (ref, revision) => { changed.push({ ref, revision }); });
        try {
          await this.persist(state);
        } catch (error) {
          for (const { ref } of changed) this.metadataRevisions.delete(refKey(ref));
          throw error;
        }
        for (const { ref, revision } of changed) {
          if (revision === null) this.metadataRevisions.delete(refKey(ref));
          else this.recordMetadataRevision(ref, revision);
        }
        resolveResult(value);
      } catch (error) {
        rejectResult(error);
      }
    });
    return result;
  }

  private async load(): Promise<State> {
    try {
      const entry = await lstat(this.statePath);
      if (!entry.isFile() || entry.isSymbolicLink() || entry.size > MAX_STATE_BYTES) {
        throw new TerminalStateCorruptError();
      }
      const state = StateSchema.parse(JSON.parse(await readFile(this.statePath, "utf8")));
      await this.applyLaunchFacts(state);
      this.seedMetadataRevisions(state);
      return state;
    } catch (error) {
      if (isMissing(error)) return { schemaVersion: 2, revision: 0, workspaces: {} };
      if (error instanceof TerminalStateCorruptError) throw error;
      throw new TerminalStateCorruptError();
    }
  }

  /** Fills in each tab's launch facts from their own file; facts already in the state (an earlier build) win. */
  private async applyLaunchFacts(state: State): Promise<void> {
    const facts = await readLaunchFacts(this.launchFactsPath);
    if (facts.size === 0) return;
    for (const workspace of Object.values(state.workspaces)) {
      for (const [tabId, tab] of Object.entries(workspace.tabs)) {
        const saved = facts.get(launchFactsKey(workspace.id, tabId, tab.zellijTabName));
        if (!saved) continue;
        for (const key of LAUNCH_FACT_KEYS) {
          if (tab[key] === undefined && saved[key] !== undefined) tab[key] = saved[key];
        }
      }
    }
  }

  /**
   * Writes the state the previous runtime can read (no launch facts), after
   * the launch facts file. A crash between the two leaves facts for tabs the
   * state does not list yet, which are ignored and dropped on the next write.
   */
  private async persist(state: State): Promise<void> {
    const parsed = StateSchema.parse(state);
    const facts = new Map<string, LaunchFacts>();
    for (const workspace of Object.values(parsed.workspaces)) {
      for (const [tabId, tab] of Object.entries(workspace.tabs)) {
        const entry: LaunchFacts = {};
        for (const key of LAUNCH_FACT_KEYS) {
          if (tab[key] !== undefined) entry[key] = tab[key];
          delete tab[key];
        }
        if (Object.keys(entry).length > 0) facts.set(launchFactsKey(workspace.id, tabId, tab.zellijTabName), entry);
      }
    }
    const serialized = serializeLaunchFacts(facts);
    if (serialized !== this.writtenLaunchFacts) {
      await writeTextAtomic(this.launchFactsPath, serialized);
      this.writtenLaunchFacts = serialized;
    }
    await writeTextAtomic(this.statePath, `${JSON.stringify(parsed, null, 2)}\n`);
  }

  private async persistSnapshot(snapshot: TerminalSnapshot): Promise<void> {
    const content = `${JSON.stringify(SnapshotSchema.parse(snapshot))}\n`;
    if (Buffer.byteLength(content) > MAX_TERMINAL_SNAPSHOT_BYTES) {
      throw new TerminalRuntimeError("capacity");
    }
    const target = this.snapshotPath(snapshot.terminalRef.tabId);
    await writeTextAtomic(target, content);
  }

  private snapshotPath(tabIdInput: string): string {
    return join(this.snapshotDirectory, `${TerminalTabIdSchema.parse(tabIdInput)}.json`);
  }

  private toPublicWorkspace(workspace: InternalWorkspace): TerminalWorkspace {
    const tabs = Object.values(workspace.tabs)
      .sort((left, right) => left.order - right.order || left.createdAt.localeCompare(right.createdAt))
      .map((tab) => this.toPublicTab(tab));
    const common = {
      id: workspace.id,
      canonicalSize: workspace.canonicalSize,
      status: workspace.status,
      revision: workspace.revision,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
      tabs,
    };
    return TerminalWorkspaceSchema.parse(workspace.scope === "main"
      ? { ...common, scope: "main" }
      : { ...common, scope: "project", projectId: workspace.projectId });
  }

  private seedMetadataRevisions(state: State): void {
    for (const workspace of Object.values(state.workspaces)) {
      for (const tab of Object.values(workspace.tabs)) {
        const ref = { workspaceId: workspace.id, tabId: tab.id };
        if (!this.metadataRevisions.has(refKey(ref))) this.recordMetadataRevision(ref, tab.revision);
      }
    }
  }

  private recordMetadataRevision(ref: TerminalRef, revision: number): void {
    const key = refKey(ref);
    this.metadataRevisions.delete(key);
    this.metadataRevisions.set(key, revision);
    // An evicted tab is seeded again at its current revision: only a conservative conflict.
    while (this.metadataRevisions.size > MAX_METADATA_REVISIONS) {
      this.metadataRevisions.delete(this.metadataRevisions.keys().next().value!);
    }
  }

  /** A metadata edit read at `baseRevision` saw the tab's current name and ui-state. */
  private assertMetadataBase(ref: TerminalRef, tab: InternalTab, baseRevision: number): void {
    const since = this.metadataRevisions.get(refKey(ref)) ?? tab.revision;
    if (baseRevision < since || baseRevision > tab.revision) throw new TerminalRuntimeError("conflict");
  }

  private toPublicTab(tab: InternalTab): TerminalTab {
    const {
      zellijTabName: _tabName,
      zellijTabId: _tabId,
      zellijPaneId: _paneId,
      zellijPaneAssignedAt: _paneAssignedAt,
      migrationKey: _migrationKey,
      startupCommand: _startupCommand,
      heldOnExit: _heldOnExit,
      exitRecorded: _exitRecorded,
      ...publicTab
    } = tab;
    return TerminalTabSchema.parse({ ...publicTab, incarnation: terminalTabIncarnation(tab) });
  }
}

async function writeTextAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporaryPath = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  const handle = await open(temporaryPath, "wx", 0o600);
  try {
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporaryPath, path);
    const directoryHandle = await open(dirname(path), "r");
    try {
      await directoryHandle.sync();
    } finally {
      await directoryHandle.close();
    }
  } catch (error) {
    try {
      await rm(temporaryPath, { force: true });
    } catch (cleanupError) {
      console.error(
        "terminal workspace temporary-file cleanup failed",
        cleanupError instanceof Error ? cleanupError.name : "unknown_error",
      );
    }
    throw error;
  }
}

function workspaceId(): `tws_${string}` {
  return `tws_${randomBytes(16).toString("hex")}`;
}

function tabId(): `tt_${string}` {
  return `tt_${randomBytes(16).toString("hex")}`;
}

function zellijWorkspaceName(): string {
  return `matrix-w-${randomBytes(16).toString("hex")}`;
}

function zellijTabName(): string {
  return `matrix-tab-${randomBytes(16).toString("hex")}`;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
