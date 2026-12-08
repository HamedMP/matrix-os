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
import { TerminalEngineSchema, type TerminalEngine } from "@matrix-os/contracts/terminal-engine";
import { TerminalSpaceSlugSchema, terminalSpaceSlug } from "@matrix-os/contracts/terminal-search";
import {
  applyAddressFacts, extractAddressFacts, MAX_RETIRED_ADDRESS_SPACES, readAddressFacts, retireAddressSpace,
} from "./address-facts.js";
import { TerminalRuntimeError } from "./errors.js";
import { engineSessionName, storedTabEngine, tabSessionName } from "./engine-routing-adapter.js";
import { isHerdrSessionName } from "./herdr-labels.js";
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
/**
 * Read ceiling for the herdr workspace file only. Writes stay within
 * MAX_STATE_BYTES; a file an earlier build saved past it is still read, so it
 * can be shrunk instead of failing every read.
 */
const MAX_RECOVERABLE_STATE_BYTES = 4 * MAX_STATE_BYTES;
/** The most tabs a workspace listing accepts (`TerminalWorkspaceSchema`). */
const MAX_WORKSPACE_TABS = 10_000;
const DEFAULT_SIZE = { cols: 120, rows: 36 } as const;
const StartupCommandSchema = z.array(z.string().min(1).max(4096)).max(128);
const InternalTabSchema = TerminalTabSchema.omit({}).extend({
  engine: TerminalEngineSchema.optional(),
  previousEngine: TerminalEngineSchema.optional(),
  previousBinding: z.object({
    tabId: z.number().int().nonnegative(), paneId: z.string().regex(/^terminal_[0-9]+$/),
    cwd: TerminalTabSchema.shape.cwd, status: TerminalTabSchema.shape.status,
    processIdentity: z.string().regex(/^[0-9]+:[0-9]+$/).max(64).optional(),
    assignedAt: z.string().datetime({ offset: true }).optional(),
  }).strict().optional(),
  migrationSeed: z.string().regex(/^seed-[a-f0-9-]{36}$/).optional(),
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
  // The `<n>` of the tab's address `<computer>:<space>/<n>` (spec 2772 S1):
  // assigned once, never reused in the workspace, so reordering other tabs never moves it.
  // Saved in the address facts file, never in this one (see address-facts.ts).
  addressNumber: z.number().int().min(1).max(99_999).optional(),
}).strict();
const InternalWorkspaceBaseSchema = z.object({
  id: TerminalWorkspaceIdSchema,
  // `matrix-w-` runs on Zellij, `matrix-h-` on herdr-core (spec 2772 E2).
  zellijSessionName: z.string().regex(/^matrix-[wh]-[0-9a-f]{32}$/),
  // Absent in state written before spec 2772: such workspaces are Zellij.
  engine: TerminalEngineSchema.optional(),
  // The next tab address number and the `<space>` of this workspace's
  // addresses (spec 2772 S1), assigned once. Address facts, like addressNumber.
  nextAddressNumber: z.number().int().min(1).max(100_000).optional(),
  addressSpace: TerminalSpaceSlugSchema.optional(),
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
  // Spaces of deleted workspaces, never given to another (an address fact).
  retiredAddressSpaces: z.array(TerminalSpaceSlugSchema).max(MAX_RETIRED_ADDRESS_SPACES).optional(),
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

const HerdrWorkspacesSchema = z.object({
  version: z.literal(1),
  workspaces: z.record(TerminalWorkspaceIdSchema, InternalWorkspaceSchema),
}).strict();

type State = z.infer<typeof StateSchema>;
type InternalWorkspace = z.infer<typeof InternalWorkspaceSchema>;
type InternalTab = z.infer<typeof InternalTabSchema>;
export type TerminalRuntimeWorkspaceState = InternalWorkspace;
export type TerminalRuntimeTabState = InternalTab;
export interface RollbackTarget {
  processIdentity: string;
  tab: InternalTab;
  session: string;
  ids: { tabId: number; paneId: string };
  cwd: string;
}
const RollbackId = z.string().regex(/^[a-f0-9]{32}$/);
const RollbackOriginal = z.object({ id: RollbackId, state: StateSchema }).strict();
export type TerminalSnapshot = z.infer<typeof SnapshotSchema>;

export class TerminalStateCorruptError extends Error {
  constructor() {
    super("Terminal workspace state is corrupt");
    this.name = "TerminalStateCorruptError";
  }
}

export interface TerminalWorkspaceStoreOptions {
  homePath: string;
  /** The engine new workspaces take (host `MATRIX_TERMINAL_ENGINE`); existing ones keep theirs. */
  newWorkspaceEngine?: TerminalEngine;
  statePath?: string;
  now?: () => Date;
}

/** A tab that exited, failed or was deleted; the incarnation tells it from a later tab with the same ids. */
export interface EndedTerminalTab { workspaceId: string; tabId: string; incarnation: string }

export class TerminalWorkspaceStore {
  private tabEndListener: ((tab: EndedTerminalTab) => void) | undefined;
  private readonly statePath: string;
  private readonly snapshotDirectory: string;
  private readonly launchFactsPath: string;
  private readonly now: () => Date;
  private newWorkspaceEngine: TerminalEngine;
  private writes: Promise<void> = Promise.resolve();
  /** The launch facts file as last written, so unchanged facts are not rewritten. */
  private writtenLaunchFacts: string | null = null;
  /**
   * herdr workspaces live in their own file, never in the state file: the
   * previous release reads that file with a strict Zellij-only schema after a
   * bundle downgrade and would reject all of it (spec 2772 E2).
   */
  private readonly rollbackOriginalPath: string;
  private readonly rollbackDecisionPath: string;
  private readonly bindingsPath: string;
  private bindingsOnDisk = serializeHerdrWorkspaces({});
  private readonly herdrWorkspacesPath: string;
  private herdrWorkspacesOnDisk = serializeHerdrWorkspaces({});
  /** herdr workspaces a loaded state hides behind a Zellij workspace of the same scope; every save keeps them on disk. */
  private readonly hiddenHerdrWorkspaces = new WeakMap<State, Record<string, InternalWorkspace>>();
  private warnedHiddenHerdrWorkspaces = false;
  /** The state file as last read or written, so an unchanged state is not rewritten. */
  private writtenState: string | null = null;
  private readonly addressFactsPath: string;
  /** The address facts file as last written. */
  private writtenAddressFacts: string | null = null;

  constructor(options: TerminalWorkspaceStoreOptions) {
    this.statePath = options.statePath ?? join(options.homePath, "system", "terminal-workspaces.json");
    this.snapshotDirectory = join(dirname(this.statePath), "terminal-workspaces", "scrollback");
    this.launchFactsPath = join(dirname(this.statePath), "terminal-workspaces", "launch-facts.json");
    this.rollbackOriginalPath = join(dirname(this.statePath), "terminal-workspaces", "rollback-original.json");
    this.rollbackDecisionPath = join(dirname(this.statePath), "terminal-workspaces", "rollback-committed.json");
    this.bindingsPath = join(dirname(this.statePath), "terminal-workspaces", "engine-bindings.json");
    this.herdrWorkspacesPath = join(dirname(this.statePath), "terminal-workspaces", "herdr-workspaces.json");
    this.addressFactsPath = join(dirname(this.statePath), "terminal-workspaces", "address-facts.json");
    this.now = options.now ?? (() => new Date());
    this.newWorkspaceEngine = options.newWorkspaceEngine ?? "zellij";
  }

  /** `listener` hears of each tab that exits, fails or is deleted, once the change is saved. One listener. */
  onTabEnded(listener: (tab: EndedTerminalTab) => void): void {
    this.tabEndListener = listener;
  }

  private tabsEnded(workspaceId: string, tabs: ReadonlyArray<{ id: string; zellijTabName: string }>): void {
    for (const tab of tabs) {
      try {
        this.tabEndListener?.({ workspaceId, tabId: tab.id, incarnation: terminalTabIncarnation(tab) });
      } catch (error: unknown) {
        // The tab's record is already saved; a listener's failure must not undo or hide that.
        console.warn("[terminal-runtime] tab end listener failed", error instanceof Error ? error.name : "unknown_error");
      }
    }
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
            ...this.newWorkspaceIdentity(),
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
            ...this.newWorkspaceIdentity(),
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

  private newWorkspaceIdentity(): { zellijSessionName: string; engine?: TerminalEngine } {
    return this.newWorkspaceEngine === "herdr"
      ? { zellijSessionName: herdrWorkspaceName(), engine: "herdr" }
      : { zellijSessionName: zellijWorkspaceName() };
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
        ...(workspace.engine && workspace.engine !== storedTabEngine(workspace, {}) ? { engine: workspace.engine } : {}),
        ...nextAddress(workspace),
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
        ...nextAddress(workspace),
      });
      workspace.tabs[id] = tab;
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
      return this.toPublicTab(tab);
    });
  }

  /** Gives every tab without one an address number, oldest first. Idempotent. */
  async assignAddressNumbers(): Promise<void> {
    const state = await this.load();
    const missing = Object.values(state.workspaces).some((workspace) => Object.values(workspace.tabs).some((tab) => tab.addressNumber === undefined));
    if (!missing) return;
    await this.mutate((current) => {
      let changed = false;
      for (const workspace of Object.values(current.workspaces)) {
        // Stable sort: tabs created in the same millisecond keep their creation (insertion) order.
        const unnumbered = Object.values(workspace.tabs)
          .filter((tab) => tab.addressNumber === undefined)
          .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.order - right.order);
        for (const tab of unnumbered) {
          const assigned = nextAddress(workspace);
          if (assigned.addressNumber === undefined) break;
          tab.addressNumber = assigned.addressNumber;
          changed = true;
        }
      }
      if (changed) current.revision += 1;
    });
  }

  /**
   * Gives each project workspace in `names` (workspace id to folder name)
   * that has none its address space, once. A space another workspace holds,
   * or a deleted workspace held, is never given again. Idempotent.
   */
  async assignAddressSpaces(names: ReadonlyMap<string, string>): Promise<void> {
    await this.mutate((state) => {
      // Stable sort: workspaces created in the same millisecond keep their creation (insertion) order.
      const workspaces = Object.values(state.workspaces)
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
      const taken = new Set<string>([MAIN_ADDRESS_SPACE, ...(state.retiredAddressSpaces ?? [])]);
      const hidden = Object.values(this.hiddenHerdrWorkspaces.get(state) ?? {});
      for (const workspace of [...workspaces, ...hidden]) if (workspace.addressSpace) taken.add(workspace.addressSpace);
      let changed = false;
      for (const workspace of workspaces) {
        const name = names.get(workspace.id);
        if (workspace.scope !== "project" || workspace.addressSpace || name === undefined) continue;
        const space = uniqueAddressSpace(terminalSpaceSlug(name), workspace.id, taken);
        workspace.addressSpace = space;
        taken.add(space);
        changed = true;
      }
      if (changed) state.revision += 1;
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
  async listRuntimeWorkspaces(includeHidden = false): Promise<InternalWorkspace[]> {
    const state = await this.load();
    const hidden = includeHidden ? Object.values(this.hiddenHerdrWorkspaces.get(state) ?? {}) : [];
    return [...Object.values(state.workspaces), ...hidden]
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

  setNewWorkspaceEngine(engine: TerminalEngine): void {
    this.newWorkspaceEngine = engine;
  }

  async commitEngineMove(ref: TerminalRef, expected: InternalTab, target: {
    engine: TerminalEngine; tabId: number; paneId: string; cwd: string; migrationSeed?: string;
  }, guard: () => void): Promise<void> {
    await this.mutate((state) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab || tab.revision !== expected.revision || tab.zellijTabName !== expected.zellijTabName
        || tab.zellijTabId !== expected.zellijTabId || tab.zellijPaneId !== expected.zellijPaneId
        || tab.engine !== expected.engine || tab.nativeHost || tab.previousEngine) throw new TerminalRuntimeError("conflict");
      if (tab.zellijTabId === null || tab.zellijPaneId === null) throw new TerminalRuntimeError("conflict");
      tab.previousBinding = { tabId: tab.zellijTabId, paneId: tab.zellijPaneId, cwd: tab.cwd, status: tab.status,
        ...(tab.zellijPaneAssignedAt && { assignedAt: tab.zellijPaneAssignedAt }) };
      tab.previousEngine = storedTabEngine(workspace, tab);
      if (target.migrationSeed) tab.migrationSeed = target.migrationSeed;
      tab.engine = target.engine;
      tab.zellijTabId = target.tabId;
      tab.zellijPaneId = target.paneId;
      tab.cwd = target.cwd;
      tab.zellijPaneAssignedAt = this.now().toISOString();
      workspace.engine = target.engine;
      tab.revision++;
      workspace.revision++;
      state.revision++;
    }, guard);
  }

  async restorePreviousBinding(ref: TerminalRef, expected: InternalTab): Promise<void> {
    await this.mutate((state) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab?.previousBinding || !tab.previousEngine || tab.revision !== expected.revision
        || tab.zellijTabName !== expected.zellijTabName || tab.previousEngine !== expected.previousEngine
        || tab.zellijPaneId !== expected.zellijPaneId) throw new TerminalRuntimeError("conflict");
      const source = tab.previousBinding;
      tab.engine = tab.previousEngine;
      tab.zellijTabId = source.tabId;
      tab.zellijPaneId = source.paneId;
      tab.cwd = source.cwd;
      tab.status = source.status;
      if (source.assignedAt) tab.zellijPaneAssignedAt = source.assignedAt;
      else delete tab.zellijPaneAssignedAt;
      delete tab.exitCode;
      delete tab.previousBinding;
      delete tab.previousEngine;
      delete tab.migrationSeed;
      workspace.status = "running";
      tab.revision++;
      workspace.revision++;
      state.revision++;
    });
  }

  async clearPreviousEngine(ref: TerminalRef, internalName: string, engine: TerminalEngine): Promise<void> {
    await this.mutate((state) => {
      const tab = state.workspaces[ref.workspaceId]?.tabs[ref.tabId];
      if (tab?.zellijTabName === internalName && tab.previousEngine === engine) {
        delete tab.previousEngine;
        delete tab.previousBinding;
        delete tab.migrationSeed;
        delete tab.heldOnExit;
        delete tab.exitRecorded;
      }
    });
  }

  async setZellijTabDefaults(): Promise<void> {
    await this.mutate((state) => {
      for (const workspace of Object.values(state.workspaces)) {
        if (workspace.engine === "herdr") workspace.engine = "zellij";
      }
    });
  }

  async promoteEmptyZellijWorkspaces(): Promise<void> {
    await this.mutate((state) => {
      for (const workspace of Object.values(state.workspaces)) {
        if (workspace.engine !== "herdr") workspace.engine = "herdr";
      }
    });
  }

  async finalizeEngineRollback(targets: readonly RollbackTarget[], guard: () => void): Promise<void> {
    const staged = new Map(targets.map((target) => [target.tab.id, target]));
    await this.mutate((state) => {
      if (Object.keys(this.hiddenHerdrWorkspaces.get(state) ?? {}).length) throw new TerminalRuntimeError("conflict");
      for (const workspace of Object.values(state.workspaces)) {
        for (const tab of Object.values(workspace.tabs)) {
          if (tab.previousEngine) throw new TerminalRuntimeError("conflict");
          if (storedTabEngine(workspace, tab) === "herdr") {
            if (tab.status === "exited" || tab.status === "failed") {
              tab.zellijTabId = null;
              tab.zellijPaneId = null;
            } else {
              const target = staged.get(tab.id);
              if (!target || target.tab.workspaceId !== workspace.id || target.tab.zellijTabName !== tab.zellijTabName
                || target.tab.status !== tab.status || target.tab.zellijPaneAssignedAt !== tab.zellijPaneAssignedAt
                || target.tab.zellijPaneId !== tab.zellijPaneId || target.tab.zellijTabId !== tab.zellijTabId
                || target.session !== engineSessionName(workspace.zellijSessionName, "zellij")) throw new TerminalRuntimeError("conflict");
              if (tab.zellijTabId === null || tab.zellijPaneId === null) throw new TerminalRuntimeError("conflict");
              tab.previousEngine = "herdr";
              tab.previousBinding = { tabId: tab.zellijTabId, paneId: tab.zellijPaneId, cwd: target.cwd, status: tab.status,
                processIdentity: target.processIdentity, ...(tab.zellijPaneAssignedAt && { assignedAt: tab.zellijPaneAssignedAt }) };
              tab.zellijTabId = target.ids.tabId;
              tab.zellijPaneId = target.ids.paneId;
              tab.zellijPaneAssignedAt = this.now().toISOString();
              tab.cwd = target.cwd;
              tab.revision++;
              delete tab.heldOnExit;
              delete tab.exitRecorded;
              staged.delete(tab.id);
            }
          }
          delete tab.engine;
        }
        delete workspace.engine;
        workspace.zellijSessionName = engineSessionName(workspace.zellijSessionName, "zellij");
        workspace.revision++;
      }
      if (staged.size) throw new TerminalRuntimeError("conflict");
      state.revision++;
    }, guard, true);
    this.newWorkspaceEngine = "zellij";
  }

  private async rollbackDecision(): Promise<string | undefined> {
    return RollbackId.optional().parse(await readStateJson(this.rollbackDecisionPath, 128));
  }

  async rollbackCommitted(): Promise<boolean> { return Boolean(await this.rollbackDecision()); }

  async clearRollbackDecision(): Promise<void> {
    await this.mutate(() => undefined);
    await rm(this.rollbackDecisionPath, { force: true });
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
    const removed = await this.mutate((state) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      delete workspace.tabs[ref.tabId];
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
      return tab;
    });
    this.tabsEnded(ref.workspaceId, [removed]);
    await rm(this.snapshotPath(ref.tabId), { force: true });
  }

  async checkpointTab(refInput: TerminalRef, input: {
    ansi: string;
    viewport: string[];
    scrollback: string[];
  }, expected?: { session: string; paneId: string }): Promise<TerminalSnapshot> {
    const ref = TerminalRefSchema.parse(refInput);
    return this.mutate(async (state) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      if (expected && (tab.zellijPaneId !== expected.paneId || tabSessionName(workspace, tab) !== expected.session)) {
        throw new TerminalRuntimeError("conflict");
      }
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
    return this.mutate((state) => {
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
    return this.mutate((state) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      if (tab.revision !== baseRevision) throw new TerminalRuntimeError("conflict");
      tab.name = name;
      tab.revision += 1;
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
    return this.mutate((state) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      if (tab.revision !== baseRevision) throw new TerminalRuntimeError("conflict");
      tab.uiState = {
        placement: input.placement ?? tab.uiState?.placement ?? "active",
        lastSeenSeq: input.lastSeenSeq === undefined ? tab.uiState?.lastSeenSeq ?? null : input.lastSeenSeq,
        pinned: input.pinned ?? tab.uiState?.pinned ?? false,
        ...(tab.uiState?.layoutName ? { layoutName: tab.uiState.layoutName } : {}),
        ...(tab.uiState?.legacyTabs ? { legacyTabs: tab.uiState.legacyTabs } : {}),
      };
      tab.revision += 1;
      tab.updatedAt = now;
      workspace.revision += 1;
      workspace.updatedAt = now;
      state.revision += 1;
      return this.toPublicTab(tab);
    });
  }

  /** Finalize only the exact pre-dispatch canonical reservation. No source authority. */
  async completeNativeDispatch(ref: TerminalRef, expectedIncarnation: string, expected: NonNullable<TerminalTab["nativeHost"]>, outcome: "never-dispatched" | "settled" | "uncertain"): Promise<TerminalTab> {
    const ended: Array<{ id: string; zellijTabName: string }> = [];
    const completed = await this.mutate(state => {
      const workspace = state.workspaces[ref.workspaceId], tab = workspace?.tabs[ref.tabId];
      if (!tab || !workspace || terminalTabIncarnation(tab) !== expectedIncarnation
        || tab.nativeHost?.path !== expected.path || tab.nativeHost.generation !== expected.generation) throw new TerminalRuntimeError("conflict");
      if (outcome !== "settled") ended.push({ id: tab.id, zellijTabName: tab.zellijTabName });
      if (outcome === "never-dispatched") {
        // Only the reserving producer can supply this trusted pre-spawn outcome.
        delete tab.nativeHost; delete tab.startupCommand; tab.status = "failed"; tab.exitCode = null;
      } else if (outcome === "settled") delete tab.nativeHost.dispatchPending;
      else { tab.status = "unavailable"; tab.exitCode = null; }
      tab.revision++; tab.updatedAt = this.now().toISOString(); workspace.revision++; workspace.updatedAt = tab.updatedAt; state.revision++;
      return this.toPublicTab(tab);
    });
    this.tabsEnded(ref.workspaceId, ended);
    return completed;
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
    const ended: Array<{ id: string; zellijTabName: string }> = [];
    const exited = await this.mutate((state) => {
      const workspace = state.workspaces[ref.workspaceId];
      const tab = workspace?.tabs[ref.tabId];
      if (!workspace || !tab) throw new TerminalRuntimeError("not_found");
      ended.push({ id: tab.id, zellijTabName: tab.zellijTabName });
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
    this.tabsEnded(ref.workspaceId, ended);
    return exited;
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
      retireAddressSpace(state, existing.addressSpace);
      state.revision += 1;
      return structuredClone(existing);
    });
    this.tabsEnded(workspaceId, Object.values(workspace.tabs));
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

  private async mutate<T>(operation: (state: State) => T | Promise<T>, guard?: () => void, rollback = false): Promise<T> {
    let resolveResult!: (value: T | PromiseLike<T>) => void;
    let rejectResult!: (reason?: unknown) => void;
    const result = new Promise<T>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    this.writes = this.writes.then(async () => {
      try {
        await this.recoverInterruptedRollback();
        const state = await this.loadFiles();
        const decision = rollback ? randomBytes(16).toString("hex") : undefined;
        const original = decision ? JSON.stringify({ id: decision, state }) : undefined;
        const value = await operation(state);
        if (decision && original && guard) await this.persistRollback(state, decision, original, guard);
        else await this.persist(state, guard);
        resolveResult(value);
      } catch (error) {
        rejectResult(error);
      }
    });
    return result;
  }

  private async rollbackOriginal() {
    return RollbackOriginal.optional().parse(await readStateJson(this.rollbackOriginalPath, MAX_RECOVERABLE_STATE_BYTES));
  }

  // This before-image stays authoritative while the old-bundle files are being
  // replaced. Only the atomic decision rename admits the prepared generation.
  private async persistRollback(state: State, id: string, original: string, guard: () => void): Promise<void> {
    if (Buffer.byteLength(original) > MAX_RECOVERABLE_STATE_BYTES) throw new TerminalRuntimeError("capacity");
    await writeTextAtomic(this.rollbackOriginalPath, original);
    try {
      await this.persist(state);
      await writeTextAtomic(this.rollbackDecisionPath, JSON.stringify(id), guard);
    } catch (error) {
      // A failure after rename can already have committed. Resolve it from disk.
      if (await this.rollbackDecision() !== id) {
        await this.recoverInterruptedRollback();
        throw error;
      }
    }
    await rm(this.rollbackOriginalPath, { force: true }).catch((error: unknown) => {
      console.warn("[terminal-runtime] rollback journal cleanup deferred", error instanceof Error ? error.name : "UnknownError");
    });
  }

  private async recoverInterruptedRollback(): Promise<void> {
    const original = await this.rollbackOriginal();
    if (!original) return;
    if (await this.rollbackDecision() !== original.id) {
      await this.loadFiles();
      this.writtenAddressFacts = this.writtenLaunchFacts = null;
      await this.persist(original.state);
    }
    await rm(this.rollbackOriginalPath, { force: true });
  }

  private async load(): Promise<State> {
    const original = await this.rollbackOriginal();
    if (original && await this.rollbackDecision() !== original.id) return original.state;
    return this.loadFiles();
  }

  private async loadFiles(): Promise<State> {
    try {
      const state = StateSchema.parse(await readStateJson(this.statePath) ?? { schemaVersion: 2, revision: 0, workspaces: {} });
      this.writtenState = `${JSON.stringify(state, null, 2)}\n`;
      const herdr = HerdrWorkspacesSchema.parse(await readStateJson(this.herdrWorkspacesPath, MAX_RECOVERABLE_STATE_BYTES) ?? { version: 1, workspaces: {} });
      this.herdrWorkspacesOnDisk = serializeHerdrWorkspaces(herdr.workspaces);
      const hidden: Record<string, InternalWorkspace> = {};
      const bindings = HerdrWorkspacesSchema.parse(await readStateJson(this.bindingsPath) ?? { version: 1, workspaces: {} });
      this.bindingsOnDisk = serializeHerdrWorkspaces(bindings.workspaces);
      for (const binding of Object.values(bindings.workspaces)) {
        const projection = state.workspaces[binding.id];
        if (projection && projection.zellijSessionName === binding.zellijSessionName) {
          for (const tab of Object.values(binding.tabs)) {
            const native = projection.tabs[tab.id];
            if (native && tab.previousEngine === "herdr" && tab.engine !== "herdr" && tab.previousBinding
              && native.zellijTabName === tab.zellijTabName && native.zellijPaneId === tab.zellijPaneId && native.zellijTabId === tab.zellijTabId) {
              // Preserve native edits made by a downgraded writer while source retirement was pending.
              native.previousEngine = tab.previousEngine;
              native.previousBinding = tab.previousBinding;
            } else projection.tabs[tab.id] = tab;
          }
          projection.revision = Math.max(projection.revision, binding.revision);
          if (binding.engine) projection.engine = binding.engine;
        } else if (Object.keys(binding.tabs).length) {
          herdr.workspaces[binding.id] = binding;
        }
      }
      for (const workspace of Object.values(herdr.workspaces)) {
        // A workspace the previous release made for the same scope during a downgrade wins
        // until it is removed; the herdr one stays in its file and comes back then.
        const taken = Object.values(state.workspaces).some((other) => other.id === workspace.id || (other.scope === workspace.scope
          && (other.scope === "main" || (workspace.scope === "project" && other.projectId === workspace.projectId))));
        if (taken) hidden[workspace.id] = workspace;
        else state.workspaces[workspace.id] = workspace;
      }
      this.hiddenHerdrWorkspaces.set(state, hidden);
      if (Object.keys(hidden).length > 0 && !this.warnedHiddenHerdrWorkspaces) {
        this.warnedHiddenHerdrWorkspaces = true;
        console.warn("[terminal-runtime] herdr workspaces hidden behind a zellij workspace of the same scope; they return when it is deleted:", Object.keys(hidden).length);
      }
      await this.applyLaunchFacts(state);
      applyAddressFacts(state, await readAddressFacts(this.addressFactsPath), hidden);
      return state;
    } catch (error) {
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
   * Writes the state the previous runtime can read (no launch or address
   * facts), after the facts files. A crash between them leaves facts for tabs
   * the state does not list yet, which are ignored and dropped on the next write.
   *
   * Refuse oversized state files before writing. Previously oversized files
   * can still shrink. The listing limit applies only to the public view.
   */
  private async persist(state: State, guard?: () => void): Promise<void> {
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
    // Address facts for every workspace (herdr ones included), as load applies them to all;
    // extracted before the split so neither the state file nor the herdr file carries them.
    const herdr: Record<string, InternalWorkspace> = { ...this.hiddenHerdrWorkspaces.get(state) };
    const addressFacts = extractAddressFacts(parsed, herdr);
    // The original session name keeps each workspace in one file through tab moves.
    for (const [id, workspace] of Object.entries(parsed.workspaces)) {
      if (!isHerdrSessionName(workspace.zellijSessionName)) continue;
      herdr[id] = workspace;
      delete parsed.workspaces[id as keyof typeof parsed.workspaces];
    }
    const bindings: Record<string, InternalWorkspace> = {};
    for (const workspace of [...Object.values(parsed.workspaces), ...Object.values(herdr)]) {
      if (isHerdrSessionName(workspace.zellijSessionName)) continue;
      const overlay = { ...workspace, tabs: {} as InternalWorkspace["tabs"] };
      for (const tab of Object.values(workspace.tabs)) {
        if (tab.engine === "herdr" || tab.previousEngine) {
          overlay.tabs[tab.id] = tab;
          if (tab.previousEngine === "herdr" && tab.engine !== "herdr") {
            const { previousEngine, previousBinding, migrationSeed, engine, ...native } = tab;
            workspace.tabs[tab.id] = native;
          } else delete workspace.tabs[tab.id];
        } else {
          delete tab.engine;
        }
      }
      if (overlay.engine || Object.keys(overlay.tabs).length) bindings[workspace.id] = overlay;
      delete workspace.engine;
      delete herdr[workspace.id];
    }
    const bindingsSerialized = serializeHerdrWorkspaces(bindings);
    const stateSerialized = `${JSON.stringify(parsed, null, 2)}\n`;
    const herdrSerialized = serializeHerdrWorkspaces(herdr);
    const herdrChanged = herdrSerialized !== this.herdrWorkspacesOnDisk;
    const herdrBytes = herdrChanged ? Buffer.byteLength(herdrSerialized) : 0;
    if ((herdrBytes > MAX_STATE_BYTES && herdrBytes >= Buffer.byteLength(this.herdrWorkspacesOnDisk))
      || Buffer.byteLength(stateSerialized) > MAX_STATE_BYTES || Buffer.byteLength(bindingsSerialized) > MAX_STATE_BYTES) {
      throw new TerminalRuntimeError("capacity");
    }
    const serialized = serializeLaunchFacts(facts);
    if (serialized !== this.writtenLaunchFacts) {
      await writeTextAtomic(this.launchFactsPath, serialized);
      this.writtenLaunchFacts = serialized;
    }
    if (addressFacts !== this.writtenAddressFacts) {
      await writeTextAtomic(this.addressFactsPath, addressFacts);
      this.writtenAddressFacts = addressFacts;
    }
    // Write the file that gains a workspace first, so a crash between the two writes never
    // loses one: a workspace moving into herdr lands in the herdr file before the state file
    // drops it; a rollback writes the Zellij copy before the herdr copy goes.
    const herdrIdsOnDisk = Object.keys((JSON.parse(this.herdrWorkspacesOnDisk) as { workspaces?: Record<string, unknown> }).workspaces ?? {});
    const herdrGains = Object.keys(herdr).some((id) => !herdrIdsOnDisk.includes(id));
    const writeHerdr = async () => {
      if (!herdrChanged) return;
      await writeTextAtomic(this.herdrWorkspacesPath, herdrSerialized, guard);
      this.herdrWorkspacesOnDisk = herdrSerialized;
    };
    const writeState = async () => {
      if (stateSerialized === this.writtenState) return;
      await writeTextAtomic(this.statePath, stateSerialized, guard);
      this.writtenState = stateSerialized;
    };
    const previousBindings = HerdrWorkspacesSchema.parse(JSON.parse(this.bindingsOnDisk)).workspaces;
    const gainingBinding = Object.values(bindings).some((workspace) => Object.keys(workspace.tabs)
      .some((id) => !previousBindings[workspace.id]?.tabs[id as keyof InternalWorkspace["tabs"]]));
    const writeBindings = async () => {
      if (bindingsSerialized === this.bindingsOnDisk) return;
      await writeTextAtomic(this.bindingsPath, bindingsSerialized, guard);
      this.bindingsOnDisk = bindingsSerialized;
      guard = undefined;
    };
    if (gainingBinding) await writeBindings();
    if (herdrGains) { await writeHerdr(); await writeState(); }
    else { await writeState(); await writeHerdr(); }
    if (!gainingBinding) await writeBindings();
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
    let ordered = Object.values(workspace.tabs)
      .sort((left, right) => left.order - right.order || left.createdAt.localeCompare(right.createdAt));
    // Keep the public view bounded. Older tabs remain accessible by their refs.
    ordered = ordered.slice(-MAX_WORKSPACE_TABS);
    const tabs = ordered.map((tab) => this.toPublicTab(tab));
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

  private toPublicTab(tab: InternalTab): TerminalTab {
    const {
      engine: _engine,
      previousEngine: _previousEngine,
      previousBinding: _previousBinding,
      migrationSeed: _migrationSeed,
      zellijTabName: _tabName,
      zellijTabId: _tabId,
      zellijPaneId: _paneId,
      zellijPaneAssignedAt: _paneAssignedAt,
      migrationKey: _migrationKey,
      addressNumber: _addressNumber,
      startupCommand: _startupCommand,
      heldOnExit: _heldOnExit,
      exitRecorded: _exitRecorded,
      ...publicTab
    } = tab;
    return TerminalTabSchema.parse({ ...publicTab, incarnation: terminalTabIncarnation(tab) });
  }
}

function serializeHerdrWorkspaces(workspaces: Record<string, InternalWorkspace>): string {
  return `${JSON.stringify({ version: 1, workspaces })}\n`;
}

/** A state file's JSON; undefined when missing. A symlink, non-file or oversized file is corrupt, never followed. */
async function readStateJson(path: string, maxBytes = MAX_STATE_BYTES): Promise<unknown> {
  try {
    const entry = await lstat(path);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.size > maxBytes) throw new TerminalStateCorruptError();
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

export async function writeTextAtomic(path: string, content: string, guard?: () => void): Promise<void> {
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
    guard?.();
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

/**
 * Takes the workspace's next address number. Tabs from before spec 2772 have
 * none until `assignAddressNumbers` runs; numbers start after every one in use.
 */
function nextAddress(workspace: InternalWorkspace): { addressNumber?: number } {
  const inUse = Object.values(workspace.tabs).reduce((max, tab) => Math.max(max, tab.addressNumber ?? 0), 0);
  const next = Math.max(workspace.nextAddressNumber ?? 1, inUse + 1);
  if (next > 99_999) return {};
  workspace.nextAddressNumber = next + 1;
  return { addressNumber: next };
}

export const MAIN_ADDRESS_SPACE = "main";

/** `slug`, else `slug-<id tail>`, else that with a counter: never one in `taken`. */
function uniqueAddressSpace(slug: string, workspaceId: string, taken: ReadonlySet<string>): string {
  const base = slug === MAIN_ADDRESS_SPACE ? `${MAIN_ADDRESS_SPACE}-project` : slug;
  if (!taken.has(base)) return base;
  const suffixed = terminalSpaceSlug(`${base.slice(0, 56)}-${workspaceId.slice(-6)}`);
  if (!taken.has(suffixed)) return suffixed;
  for (let counter = 2; ; counter += 1) {
    const candidate = terminalSpaceSlug(`${suffixed.slice(0, 56)}-${counter}`);
    if (!taken.has(candidate)) return candidate;
  }
}

function herdrWorkspaceName(): string {
  return `matrix-h-${randomBytes(16).toString("hex")}`;
}

function zellijTabName(): string {
  return `matrix-tab-${randomBytes(16).toString("hex")}`;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
