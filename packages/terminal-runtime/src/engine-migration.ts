import { lstat, realpath, rm } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import type { TerminalRef } from "@matrix-os/contracts";
import type { TerminalEngine, TerminalMigrationReport, TerminalMigrationReason } from "@matrix-os/contracts/terminal-engine";
import { rollbackShellLaunch } from "./rollback-shell.js";
import { migrationAgent, resolveAgentResume } from "./agent-resume.js";
import { engineSessionName, storedTabEngine } from "./engine-routing-adapter.js";
import { buildMigrationSeed, MIGRATION_RETENTION_MS, releaseMigrationSeed, stageMigrationSeed, waitForMigrationSeed } from "./migration-seed.js";
import type { HerdrCoreRuntimeAdapter } from "./herdr-core-adapter.js";
import type { TerminalRuntime, ZellijRuntimeAdapter } from "./runtime.js";
import { type RollbackTarget, type TerminalWorkspaceStore, type TerminalRuntimeTabState, type TerminalRuntimeWorkspaceState } from "./workspace-store.js";

const PASS_BUDGET = 5 * 60_000;
const STEP_TIMEOUT = 30_000;
const SHELL = /^(?:\S*\/)?-?(?:bash|dash|sh|zsh|fish|ksh|ash)(?:\s+(?:-[dfil]+|--login|--noprofile|--norc))*$/;

type RuntimeIds = { tabId: number; paneId: string };
type AgentStatus = { status: string; reportedAt: string };
type Pane = { cwd: string; command: string };
type RollbackCandidate = { workspace: TerminalRuntimeWorkspaceState; tab: TerminalRuntimeTabState;
  shell: { cwd: string; processIdentity: string } };
type Candidate = { pane: Pane; agent: ReturnType<typeof migrationAgent> };
interface Dependencies {
  store: TerminalWorkspaceStore;
  runtime: TerminalRuntime;
  herdr: Pick<HerdrCoreRuntimeAdapter, "createMigrationTab" | "migrationTerminals" | "closeTab" | "findTabByInternalName" | "dumpPaneText" | "rollbackShell">;
  zellij: ZellijRuntimeAdapter & { closeMigrationSource?(session: string, name: string, expected?: RuntimeIds): Promise<void> };
  stopZellijUnits(): Promise<void>;
  readStatus(session: string, tab: TerminalRuntimeTabState): Promise<AgentStatus | undefined>;
  homePath: string;
  directory: string;
  seed: string;
  requestedEngine: TerminalEngine;
  now?: () => number;
  timeoutMs?: number;
}

class StepTimeout extends Error {}

function live(tab: TerminalRuntimeTabState): boolean {
  return tab.status !== "exited" && tab.status !== "failed";
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

export class TerminalEngineMigration {
  private active: Promise<TerminalMigrationReport> | undefined;
  private passDeadline = Infinity;
  private rollingBack: Promise<void> | undefined;
  private stopping = false;
  private readonly shutdown = new AbortController();
  private stoppedZellij = false;
  private report: TerminalMigrationReport | undefined;
  private readonly now: () => number;
  private readonly marker: string;

  constructor(private readonly deps: Dependencies) {
    this.now = deps.now ?? Date.now;
    this.marker = join(deps.directory, "rollback");
  }

  status(): TerminalMigrationReport | undefined { return this.report; }

  async pinned(): Promise<boolean> {
    if (await this.deps.store.rollbackCommitted()) return true;
    try { await lstat(this.marker); return true; }
    catch (error) {
      if (missing(error)) return false;
      throw error;
    }
  }

  async enabled(): Promise<boolean> {
    return !this.stopping && this.deps.requestedEngine === "herdr" && !await this.pinned() && !this.rollingBack;
  }

  async needsPass(): Promise<boolean> {
    return await this.enabled() && !this.stoppedZellij;
  }

  async resume(): Promise<TerminalMigrationReport> {
    await this.rollingBack;
    await this.deps.store.clearRollbackDecision();
    await rm(this.marker, { force: true });
    if (this.deps.requestedEngine === "herdr") this.deps.store.setNewWorkspaceEngine("herdr");
    this.stoppedZellij = false;
    return this.run(true);
  }

  run(manual = false): Promise<TerminalMigrationReport> {
    if (this.active) return this.active;
    const pass = this.pass(manual).finally(() => {
      this.passDeadline = Infinity;
      this.active = undefined;
    });
    this.active = pass;
    return pass;
  }

  stop(): void { this.stopping = true; this.shutdown.abort(); }

  async drain(): Promise<void> {
    await Promise.allSettled([this.active, this.rollingBack]);
  }

  // Admission projects bindings for a target with TERMINAL_RUNTIME_GENERATION.
  // A pre-generation target can destroy those sessions with its legacy rollback.
  rollback(caller?: AbortSignal): Promise<void> {
    if (this.rollingBack) return this.rollingBack;
    const signals = [this.shutdown.signal, AbortSignal.timeout(PASS_BUDGET)];
    if (caller) signals.push(caller);
    this.rollingBack = this.restoreZellij(AbortSignal.any(signals)).finally(() => { this.rollingBack = undefined; });
    return this.rollingBack;
  }

  private async restoreZellij(signal: AbortSignal): Promise<void> {
    await this.active?.catch((error: unknown) => this.log(error));
    const visible = await this.deps.store.listRuntimeWorkspaces();
    const visibleIds = new Set(visible.map((workspace) => workspace.id));
    const candidates: RollbackCandidate[] = [];
    const retirements: { workspace: TerminalRuntimeWorkspaceState; tab: TerminalRuntimeTabState }[] = [];
    const admitted = await this.deps.store.rollbackCommitted();
    for (const workspace of await this.deps.store.listRuntimeWorkspaces(true)) {
      signal.throwIfAborted();
      if (!visibleIds.has(workspace.id)) throw new Error("Hidden terminal workspace prevents rollback");
      for (const tab of Object.values(workspace.tabs)) {
        if (tab.previousEngine) {
          if (!admitted || tab.previousEngine !== "herdr" || !tab.previousBinding?.processIdentity || storedTabEngine(workspace, tab) !== "zellij") {
            throw new Error("Terminal migration recovery is pending");
          }
          retirements.push({ workspace, tab });
          continue;
        }
        if (storedTabEngine(workspace, tab) !== "herdr" || !live(tab)) continue;
        candidates.push({ workspace, tab, shell: await this.rollbackShell(workspace, tab) });
      }
    }
    if (retirements.length) {
      if (candidates.length) throw new Error("Terminal migration recovery is pending");
      for (const { workspace, tab } of retirements) {
        signal.throwIfAborted();
        const dest = await this.zellijTarget(engineSessionName(workspace.zellijSessionName, "zellij"), tab.zellijTabName);
        if (!dest || dest.tabId !== tab.zellijTabId || dest.paneId !== tab.zellijPaneId) throw new Error("Rollback destination changed");
      }
      for (const { workspace, tab } of retirements) await this.retireRollbackSource(workspace, tab);
      return;
    }
    const staged: RollbackTarget[] = [];
    let committed = false;
    try {
      for (const candidate of candidates) {
        signal.throwIfAborted();
        await this.stageZellijTab(candidate, staged, signal);
      }
      await this.deps.runtime.commitRollback(staged, async () => {
        for (const [index, target] of staged.entries()) {
          signal.throwIfAborted();
          const candidate = candidates[index]!;
          const current = await this.rollbackShell(candidate.workspace, candidate.tab);
          const dest = await this.zellijTarget(target.session, target.tab.zellijTabName);
          if (current.cwd !== target.cwd || current.processIdentity !== candidate.shell.processIdentity
            || dest?.tabId !== target.ids.tabId || dest.paneId !== target.ids.paneId) throw new Error("Rollback binding changed");
        }
      }, signal);
      committed = true;
      this.stoppedZellij = false;
      this.report = undefined;
    } finally {
      if (!committed) {
        for (const { session, tab, ids } of staged) {
          await this.closeEngineTab(session, tab.zellijTabName, "zellij", ids).catch((error: unknown) => this.log(error));
        }
      }
    }
    // The durable decision and old-bundle projection already agree. Retire only
    // sources whose exact replacements still answer. Cleanup cannot undo admission.
    for (const { workspace, tab } of candidates) await this.retireRollbackSource(workspace, tab);
  }

  private async retireRollbackSource(workspace: TerminalRuntimeWorkspaceState, tab: TerminalRuntimeTabState) {
    await this.closePrevious(workspace, { workspaceId: workspace.id, tabId: tab.id }, tab.zellijTabName, "herdr", undefined, true)
      .catch((error: unknown) => this.log(error));
  }

  private async rollbackShell(workspace: TerminalRuntimeWorkspaceState, tab: TerminalRuntimeTabState) {
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    if (this.stopping || tab.nativeHost || tab.agent || tab.zellijPaneId === null || tab.zellijTabId === null
      || this.deps.runtime.recentlyTyped(ref, this.now())) throw new Error("Terminal workload prevents rollback");
    return this.step(async () => {
      const session = engineSessionName(workspace.zellijSessionName, "herdr");
      const holder = await this.deps.herdr.findTabByInternalName(session, tab.zellijTabName);
      if (!holder || holder.tabId !== tab.zellijTabId || holder.paneId !== tab.zellijPaneId) throw new Error("Terminal source changed");
      const shell = await this.deps.herdr.rollbackShell(session, tab.zellijPaneId!, tab.zellijTabName, this.deps.directory);
      const cwd = relative(await realpath(this.deps.homePath), await realpath(shell.cwd));
      if (!isAbsolute(shell.cwd) || cwd === ".." || cwd.startsWith("../") || isAbsolute(cwd)) throw new Error("Terminal cwd unavailable");
      return { cwd, processIdentity: shell.processIdentity };
    });
  }

  private zellijTarget(session: string, name: string) {
    const find = this.deps.zellij.findTabByInternalNameReadOnly ?? this.deps.zellij.findTabByInternalName;
    if (!find) throw new Error("Terminal inventory unavailable");
    return this.step(() => find.call(this.deps.zellij, session, name));
  }

  private async stageZellijTab({ workspace, tab, shell }: RollbackCandidate, staged: RollbackTarget[], signal: AbortSignal) {
    const session = engineSessionName(workspace.zellijSessionName, "zellij");
    const from = engineSessionName(workspace.zellijSessionName, "herdr");
    const capture = await this.step(() => this.deps.herdr.dumpPaneText(from, tab.zellijPaneId!, true, tab.zellijTabName));
    const deadline = Date.now() + (this.deps.timeoutMs ?? STEP_TIMEOUT);
    await this.deps.zellij.ensureSession(session, workspace.canonicalSize, { deadline });
    if (await this.zellijTarget(session, tab.zellijTabName)) throw new Error("Rollback target already exists");
    const file = await this.stageSeed(buildMigrationSeed(capture, new Date(this.now()), [], true));
    try {
      signal.throwIfAborted();
      // Drain the deadline-bounded create even if its client cancels in flight,
      // so its returned physical id is available for exact cleanup.
      const ids = await this.deps.zellij.createTab(session, {
        internalName: tab.zellijTabName, cwd: shell.cwd, command: [this.deps.seed, file],
      }, { deadline });
      staged.push({ tab, session, ids, cwd: shell.cwd, processIdentity: shell.processIdentity });
      await this.step((step) => waitForMigrationSeed(file, AbortSignal.any([step, signal])));
    } finally { await rm(file, { force: true }); }
  }

  private async stageSeed(text: string): Promise<string> {
    return this.step(async (signal) => {
      const file = await stageMigrationSeed(this.deps.directory, text);
      if (signal.aborted) {
        await rm(file, { force: true });
        signal.throwIfAborted();
      }
      return file;
    });
  }

  private async step<T>(operation: (signal: AbortSignal) => Promise<T>, cleanup = false): Promise<T> {
    const budget = Math.min(this.deps.timeoutMs ?? STEP_TIMEOUT, cleanup ? Infinity : this.passDeadline - this.now());
    if (budget <= 0) throw new StepTimeout();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new StepTimeout()), budget).unref();
    const { promise, reject } = Promise.withResolvers<never>();
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
    try { return await Promise.race([operation(controller.signal), promise]); }
    finally { clearTimeout(timeout); }
  }

  private async pass(manual: boolean): Promise<TerminalMigrationReport> {
    const result: TerminalMigrationReport = {
      revision: Math.max(this.now(), (this.report?.revision ?? 0) + 1), moved: 0, relaunched: 0, waiting: 0, failed: 0, reasons: {},
    };
    if (this.stopping || this.rollingBack || !manual && !await this.enabled()) return result;
    const deadline = this.passDeadline = this.now() + PASS_BUDGET;
    const workspaces = await this.deps.store.listRuntimeWorkspaces();
    await this.reconcileOrphans(workspaces, deadline);
    for (const workspace of workspaces) {
      for (const tab of Object.values(workspace.tabs)) {
        if (this.stopping || this.now() >= deadline || await this.pinned()) break;
        if (!live(tab) || storedTabEngine(workspace, tab) !== "zellij") continue;
        try {
          const outcome = await this.migrate(workspace, tab);
          if (typeof outcome === "string") {
            result.waiting++;
            this.record(result, outcome);
          } else {
            result.moved++;
            if (outcome.relaunched) result.relaunched++;
          }
        } catch (error) {
          result.failed++;
          this.record(result, error instanceof StepTimeout ? "step_timeout" : "migration_failed");
          this.log(error);
        }
      }
    }
    this.report = result;
    if (!this.stopping && !this.stoppedZellij && !this.rollingBack && !await this.pinned()) {
      this.stoppedZellij = await this.deps.runtime.stopZellijWhenUnused(() => this.step(() => this.deps.stopZellijUnits()));
    }
    return result;
  }

  private async migrate(workspace: TerminalRuntimeWorkspaceState, tab: TerminalRuntimeTabState):
  Promise<TerminalMigrationReason | { relaunched: boolean }> {
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    const source = engineSessionName(workspace.zellijSessionName, "zellij");
    const target = engineSessionName(workspace.zellijSessionName, "herdr");
    if (tab.previousEngine || tab.nativeHost || tab.status !== "running" && tab.status !== "idle"
      || tab.zellijTabId === null || tab.zellijPaneId === null) return "unsupported_tab";

    const first = await this.step(() => this.inspect(ref, source, tab));
    if (typeof first === "string") return first;
    const cwd = await this.step(async () => relative(await realpath(this.deps.homePath), await realpath(first.pane.cwd)));
    if (!isAbsolute(first.pane.cwd) || cwd === ".." || cwd.startsWith("../") || isAbsolute(cwd)) return "unsupported_tab";
    const launch = first.agent ? resolveAgentResume(first.agent, first.pane.command) : undefined;
    if (first.agent && !launch) return "agent_unknown";
    const capture = await this.step(() => this.deps.zellij.dumpPaneText!(source, tab.zellijPaneId!, true, tab.zellijTabName));
    const now = new Date(this.now());
    const notices = launch ? [`Relaunched · ${launch.join(" ")} · ${now.toISOString().slice(11, 16)}`]
      : [];
    const file = await this.stageSeed(buildMigrationSeed(capture, now, notices));
    let ids: RuntimeIds | undefined;
    let committed = false;
    let deferred: TerminalMigrationReason = "input_fence";
    try {
      ids = await this.step(async (signal) => {
        const created = await this.deps.herdr.createMigrationTab(target, {
          internalName: tab.zellijTabName, cwd, command: [this.deps.seed, file, ...(launch ? ["--after-cutover", ...launch] : rollbackShellLaunch(file + ".prompt"))],
        });
        if (signal.aborted) {
          await this.deps.herdr.closeTab(target, created.tabId, tab.zellijTabName);
          signal.throwIfAborted();
        }
        return created;
      });
      await this.step((signal) => waitForMigrationSeed(file, signal));
      committed = await this.deps.runtime.moveEngine(ref, { ...ids, cwd, engine: "herdr", ...(launch ? { migrationSeed: basename(file) } : {}) }, tab, async (signal) => {
        const current = await this.inspect(ref, source, tab);
        if (signal.aborted) return false;
        if (typeof current === "string") { deferred = current; return false; }
        return current.pane.cwd === first.pane.cwd && current.pane.command === first.pane.command;
      }, () => {
        if (this.stopping || this.rollingBack) throw new Error("Terminal engine rollback requested");
      });
      if (!committed) return deferred;
      await this.closePrevious(workspace, ref, tab.zellijTabName, "zellij", launch ? basename(file) : undefined).catch((error: unknown) => this.log(error));
      return { relaunched: Boolean(launch) };
    } finally {
      if (!committed && ids) {
        // A failure acknowledged after the atomic rename can still have committed.
        const saved = (await this.deps.store.getRuntimeWorkspace(ref.workspaceId))?.tabs[ref.tabId];
        if (saved?.engine !== "herdr" || saved.zellijPaneId !== ids.paneId) {
          await this.step(() => this.deps.herdr.closeTab(target, ids!.tabId, tab.zellijTabName), true).catch((error: unknown) => this.log(error));
        }
      }
      await rm(file, { force: true });
    }
  }

  private async inspect(ref: TerminalRef, session: string, tab: TerminalRuntimeTabState):
  Promise<Candidate | TerminalMigrationReason> {
    if (this.deps.runtime.recentlyTyped(ref, this.now())) {
      return "recent_input";
    }
    const pane = await this.deps.zellij.migrationPane?.(session, tab.zellijTabId!, tab.zellijPaneId!, tab.zellijTabName);
    if (!pane) return "unsupported_tab";
    const agent = migrationAgent(pane.command);
    const status = await this.deps.readStatus(session, tab);
    if (this.deps.runtime.recentlyTyped(ref, this.now())) return "recent_input";
    if (status?.status === "working") return "working";
    if (status?.status === "blocked" || status?.status === "waiting") {
      return this.now() - Date.parse(status.reportedAt) >= MIGRATION_RETENTION_MS ? "needs_you" : "waiting";
    }
    if (agent || tab.agent) {
      if (!agent || status?.status !== "idle" && status?.status !== "done") return "agent_unknown";
    } else if (!SHELL.test(pane.command.trim())) {
      return "busy";
    }
    return { pane, agent };
  }

  private async reconcileOrphans(workspaces: TerminalRuntimeWorkspaceState[], deadline = Infinity): Promise<void> {
    const owned = await this.deps.store.listRuntimeWorkspaces(true);
    const saved = new Set<string>();
    const uncertain = new Set<string>();
    for (const workspace of owned) for (const tab of Object.values(workspace.tabs)) {
      const key = `${engineSessionName(workspace.zellijSessionName, "herdr")}:${tab.zellijTabName}`;
      if (storedTabEngine(workspace, tab) === "herdr") saved.add(`${key}:${tab.zellijPaneId}`);
      if (tab.previousEngine === "herdr") {
        if (tab.previousBinding) saved.add(`${key}:${tab.previousBinding.paneId}`);
        else uncertain.add(key);
      }
    }
    for (const entry of await this.step(() => this.deps.herdr.migrationTerminals())) {
      if (this.stopping || this.now() >= deadline) return;
      if (!uncertain.has(`${entry.session}:${entry.name}`) && !saved.has(`${entry.session}:${entry.name}:${entry.paneId}`)) {
        await this.step(() => this.deps.herdr.closeTab(entry.session, entry.tabId, entry.name));
      }
    }
    for (const workspace of workspaces) for (const tab of Object.values(workspace.tabs)) {
      if (this.stopping || this.now() >= deadline) return;
      if (!tab.previousEngine) continue;
      const cleanup = this.closePrevious(workspace, { workspaceId: workspace.id, tabId: tab.id }, tab.zellijTabName, tab.previousEngine, tab.migrationSeed);
      if (deadline === Infinity) await cleanup;
      else await cleanup.catch((error: unknown) => this.log(error));
    }
  }

  private async closePrevious(workspace: TerminalRuntimeWorkspaceState, ref: TerminalRef, name: string, engine: TerminalEngine, seed?: string, keepProjection = false) {
    const canonical = await this.deps.store.getRuntimeWorkspace(ref.workspaceId);
    const tab = canonical?.tabs[ref.tabId];
    if (!canonical || !tab || tab.zellijTabName !== name || tab.previousEngine !== engine || !tab.previousBinding) {
      throw new Error("Terminal migration source cannot be verified");
    }
    const source = tab.previousBinding;
    const targetEngine = storedTabEngine(canonical, tab);
    const lookup = (which: TerminalEngine) => this.step(() => {
      const adapter = this.deps[which];
      const find = which === "zellij" ? this.deps.zellij.findTabByInternalNameReadOnly : undefined;
      if (find) return find.call(this.deps.zellij, engineSessionName(workspace.zellijSessionName, which), name);
      if (!adapter.findTabByInternalName) throw new Error("Terminal inventory unavailable");
      return adapter.findTabByInternalName(engineSessionName(workspace.zellijSessionName, which), name);
    });
    const holder = await lookup(engine);
    if (holder && (source.tabId !== holder.tabId || source.paneId !== holder.paneId)) throw new Error("Terminal source changed");
    const destination = await lookup(targetEngine);
    if (!destination && holder && !keepProjection) {
      await this.deps.runtime.recoverEngineSource(ref, tab);
      return;
    }
    if (!destination || destination.tabId !== tab.zellijTabId || destination.paneId !== tab.zellijPaneId) {
      throw new Error("Terminal destination cannot be verified");
    }
    if (holder && engine === "herdr") {
      const shell = await this.step(() => this.deps.herdr.rollbackShell(engineSessionName(workspace.zellijSessionName, engine), holder.paneId, name, this.deps.directory));
      if (source.processIdentity && (shell.processIdentity !== source.processIdentity
        || relative(await realpath(this.deps.homePath), await realpath(shell.cwd)) !== source.cwd)) throw new Error("Rollback source changed");
    }
    if (holder) await this.closeEngineTab(engineSessionName(workspace.zellijSessionName, engine), name, engine, source);
    if (seed) await releaseMigrationSeed(this.deps.directory, seed);
    await this.deps.store.clearPreviousEngine(ref, name, engine);
  }

  private async closeEngineTab(session: string, name: string, engine: TerminalEngine, expected?: RuntimeIds): Promise<void> {
    await this.step(async () => {
      if (engine === "zellij" && this.deps.zellij.closeMigrationSource) {
        await this.deps.zellij.closeMigrationSource(session, name, expected);
      } else {
        const adapter = this.deps[engine];
        const ids = await adapter.findTabByInternalName?.(session, name, { includeEnded: true });
        if (ids && expected && (ids.tabId !== expected.tabId || ids.paneId !== expected.paneId)) throw new Error("Terminal source changed");
        if (ids) await adapter.closeTab!(session, ids.tabId, name);
      }
    });
  }

  private record(result: TerminalMigrationReport, reason: TerminalMigrationReason): void {
    result.reasons[reason] = (result.reasons[reason] ?? 0) + 1;
  }

  private log(error: unknown): void {
    console.warn("[terminal-runtime] engine migration step failed", error instanceof Error ? error.name : "UnknownError");
  }
}
