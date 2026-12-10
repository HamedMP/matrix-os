import { createHash } from "node:crypto";
import { lstat, readFile, realpath, rm } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import type { TerminalRef } from "@matrix-os/contracts";
import type { TerminalEngine, TerminalMigrationReport, TerminalMigrationReason } from "@matrix-os/contracts/terminal-engine";
import { z } from "zod/v4";
import { migrationAgent, resolveAgentResume } from "./agent-resume.js";
import { engineSessionName, storedTabEngine } from "./engine-routing-adapter.js";
import { buildMigrationSeed, MIGRATION_RETENTION_MS, releaseMigrationSeed, stageMigrationSeed, waitForMigrationSeed } from "./migration-seed.js";
import type { HerdrCoreRuntimeAdapter } from "./herdr-core-adapter.js";
import type { TerminalRuntime, ZellijRuntimeAdapter } from "./runtime.js";
import { writeTextAtomic, type TerminalWorkspaceStore, type TerminalRuntimeTabState, type TerminalRuntimeWorkspaceState } from "./workspace-store.js";

const HOUR = 60 * 60_000;
const PASS_BUDGET = 5 * 60_000;
const STEP_TIMEOUT = 30_000;
const SHELL = /^(?:\S*\/)?-?(?:bash|dash|sh|zsh|fish|ksh|ash)(?:\s+(?:-[dfil]+|--login|--noprofile|--norc))*$/;

const BusyState = z.object({ key: z.string().length(64), since: z.number(), notifiedAt: z.number().optional() });
const BusyFacts = z.record(z.string().regex(/^matrix-tab-[a-f0-9]{32}$/), BusyState);
type Busy = z.infer<typeof BusyState>;
type RuntimeIds = { tabId: number; paneId: string };
// An untimed report has no age, so it never reaches the 7-day "needs you" retention.
type AgentStatus = { status: string; reportedAt?: string };
type Pane = { cwd: string; command: string };
type Candidate = { pane: Pane; forced: boolean; agent: ReturnType<typeof migrationAgent> };
interface Dependencies {
  store: TerminalWorkspaceStore;
  runtime: TerminalRuntime;
  herdr: Pick<HerdrCoreRuntimeAdapter, "createMigrationTab" | "migrationTerminals" | "closeTab" | "findTabByInternalName" | "dumpPaneText">;
  zellij: ZellijRuntimeAdapter & { closeMigrationSource?(session: string, name: string): Promise<void> };
  stopZellijUnits(): Promise<void>;
  readStatus(session: string, tab: TerminalRuntimeTabState): Promise<AgentStatus | undefined>;
  homePath: string;
  directory: string;
  seed: string;
  env: NodeJS.ProcessEnv;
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
  private stoppedZellij = false;
  private report: TerminalMigrationReport | undefined;
  private readonly now: () => number;
  private readonly marker: string;
  private readonly busyPath: string;

  constructor(private readonly deps: Dependencies) {
    this.now = deps.now ?? Date.now;
    this.marker = join(deps.directory, "rollback");
    this.busyPath = join(deps.directory, "busy.json");
  }

  status(): TerminalMigrationReport | undefined { return this.report; }

  async pinned(): Promise<boolean> {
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

  stop(): void { this.stopping = true; }

  async drain(): Promise<void> {
    await Promise.allSettled([this.active, this.rollingBack]);
  }

  rollback(): Promise<void> {
    if (this.rollingBack) return this.rollingBack;
    this.rollingBack = this.restoreZellij().finally(() => { this.rollingBack = undefined; });
    return this.rollingBack;
  }

  private async restoreZellij(): Promise<void> {
    await writeTextAtomic(this.marker, "zellij\n");
    this.deps.store.setNewWorkspaceEngine("zellij");
    await this.active?.catch((error: unknown) => this.log(error));
    await this.deps.store.setZellijTabDefaults();
    this.stoppedZellij = false;
    this.report = undefined;
    await this.reconcileOrphans(await this.deps.store.listRuntimeWorkspaces());
    for (const workspace of await this.deps.store.listRuntimeWorkspaces()) {
      for (const tab of Object.values(workspace.tabs)) {
        if (this.stopping) throw new Error("Terminal runtime is shutting down");
        if (!live(tab) || storedTabEngine(workspace, tab) !== "herdr") continue;
        await this.restoreZellijTab(workspace, tab);
      }
    }
    await this.deps.store.finalizeEngineRollback();
  }

  private async restoreZellijTab(workspace: TerminalRuntimeWorkspaceState, tab: TerminalRuntimeTabState): Promise<void> {
    if (tab.nativeHost || !tab.zellijPaneId) throw new Error("Terminal cannot be rolled back");
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    const session = engineSessionName(workspace.zellijSessionName, "zellij");
    const from = engineSessionName(workspace.zellijSessionName, "herdr");
    const capture = await this.step(() => this.deps.herdr.dumpPaneText(from, tab.zellijPaneId!, true, tab.zellijTabName));
    await this.step(() => this.deps.zellij.ensureSession(session, workspace.canonicalSize));
    // A prior interrupted rollback may have left an uncommitted Zellij target.
    await this.closeEngineTab(session, tab.zellijTabName, "zellij");
    const file = await this.stageSeed(buildMigrationSeed(capture, new Date(this.now()), [], true));
    try {
      const ids = await this.step(() => this.deps.zellij.createTab(session, {
        internalName: tab.zellijTabName, cwd: tab.cwd, command: [this.deps.seed, file],
      }));
      await this.step((signal) => waitForMigrationSeed(file, signal));
      if (!await this.deps.runtime.moveEngine(ref, { ...ids, cwd: tab.cwd, engine: "zellij" }, tab,
        async () => true, () => undefined)) throw new Error("Rollback could not switch terminal");
      await this.closePrevious(workspace, ref, tab.zellijTabName, "herdr");
    } finally {
      await rm(file, { force: true });
    }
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
    const busy = await this.loadBusy();
    const originalBusy = JSON.stringify(busy);
    for (const workspace of workspaces) {
      for (const tab of Object.values(workspace.tabs)) {
        if (this.stopping || this.now() >= deadline || await this.pinned()) break;
        if (!live(tab) || storedTabEngine(workspace, tab) !== "zellij") continue;
        try {
          const outcome = await this.migrate(workspace, tab, busy);
          if (typeof outcome === "string") {
            result.waiting++;
            this.record(result, outcome);
          } else {
            result.moved++;
            if (outcome.relaunched) result.relaunched++;
            delete busy[tab.zellijTabName];
          }
        } catch (error) {
          result.failed++;
          this.record(result, error instanceof StepTimeout ? "step_timeout" : "migration_failed");
          this.log(error);
        }
      }
    }
    if (JSON.stringify(busy) !== originalBusy) await writeTextAtomic(this.busyPath, JSON.stringify(busy));
    this.report = result;
    if (!this.stopping && !this.stoppedZellij && !this.rollingBack && !await this.pinned()) {
      this.stoppedZellij = await this.deps.runtime.stopZellijWhenUnused(() => this.step(() => this.deps.stopZellijUnits()));
    }
    return result;
  }

  private async migrate(workspace: TerminalRuntimeWorkspaceState, tab: TerminalRuntimeTabState, busy: Record<string, Busy>):
  Promise<TerminalMigrationReason | { relaunched: boolean }> {
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    const source = engineSessionName(workspace.zellijSessionName, "zellij");
    const target = engineSessionName(workspace.zellijSessionName, "herdr");
    if (tab.previousEngine || tab.nativeHost || tab.status !== "running" && tab.status !== "idle"
      || tab.zellijTabId === null || tab.zellijPaneId === null) return "unsupported_tab";

    const first = await this.step(() => this.inspect(ref, source, tab, busy));
    if (typeof first === "string") return first;
    const cwd = await this.step(async () => relative(await realpath(this.deps.homePath), await realpath(first.pane.cwd)));
    if (!isAbsolute(first.pane.cwd) || cwd === ".." || cwd.startsWith("../") || isAbsolute(cwd)) return "unsupported_tab";
    const capture = await this.step(() => this.deps.zellij.dumpPaneText!(source, tab.zellijPaneId!, true, tab.zellijTabName));
    const launch = first.agent ? await this.step((signal) => resolveAgentResume(first.agent!, first.pane.cwd, this.deps.env, signal)) : undefined;
    const now = new Date(this.now());
    const notices = launch ? [`Relaunched · ${launch.argv.join(" ")} · ${now.toISOString().slice(11, 16)}`,
      ...(launch.notice ? [launch.notice] : [])] : first.forced ? [`Was running · ${first.pane.command}`] : [];
    const file = await this.stageSeed(buildMigrationSeed(capture, now, notices));
    let ids: RuntimeIds | undefined;
    let committed = false;
    let deferred: TerminalMigrationReason = "input_fence";
    try {
      ids = await this.step(async (signal) => {
        const created = await this.deps.herdr.createMigrationTab(target, {
          internalName: tab.zellijTabName, cwd, command: [this.deps.seed, file, ...(launch ? ["--after-cutover", ...launch.argv] : [])],
        });
        if (signal.aborted) {
          await this.deps.herdr.closeTab(target, created.tabId, tab.zellijTabName);
          signal.throwIfAborted();
        }
        return created;
      });
      await this.step((signal) => waitForMigrationSeed(file, signal));
      committed = await this.deps.runtime.moveEngine(ref, { ...ids, cwd, engine: "herdr", ...(launch ? { migrationSeed: basename(file) } : {}) }, tab, async (signal) => {
        const current = await this.inspect(ref, source, tab, busy);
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

  private async inspect(ref: TerminalRef, session: string, tab: TerminalRuntimeTabState, busy: Record<string, Busy>):
  Promise<Candidate | TerminalMigrationReason> {
    if (this.deps.runtime.recentlyTyped(ref, this.now())) {
      delete busy[tab.zellijTabName];
      return "recent_input";
    }
    const pane = await this.deps.zellij.migrationPane?.(session, tab.zellijTabId!, tab.zellijPaneId!, tab.zellijTabName);
    if (!pane) return "unsupported_tab";
    const agent = migrationAgent(pane.command);
    const status = await this.deps.readStatus(session, tab);
    if (this.deps.runtime.recentlyTyped(ref, this.now())) return "recent_input";
    if (status?.status === "working") return "working";
    if (status?.status === "blocked" || status?.status === "waiting") {
      return status.reportedAt && this.now() - Date.parse(status.reportedAt) >= MIGRATION_RETENTION_MS ? "needs_you" : "waiting";
    }
    if (agent || tab.agent) {
      if (!agent || status?.status !== "idle" && status?.status !== "done") return "agent_unknown";
    } else if (!SHELL.test(pane.command.trim())) {
      const key = createHash("sha256").update(pane.command).update("\u0000").update(pane.cwd).digest("hex");
      let fact = busy[tab.zellijTabName];
      if (!fact || fact.key !== key) busy[tab.zellijTabName] = fact = { key, since: this.now() };
      if (this.now() - fact.since < 23 * HOUR) return "busy";
      fact.notifiedAt ??= this.now();
      if (this.now() - fact.notifiedAt < HOUR) return "moves_in_one_hour";
      return { pane, forced: true, agent };
    }
    delete busy[tab.zellijTabName];
    return { pane, forced: false, agent };
  }

  private async reconcileOrphans(workspaces: TerminalRuntimeWorkspaceState[], deadline = Infinity): Promise<void> {
    const saved = new Set(workspaces.flatMap((workspace) => Object.values(workspace.tabs)
      .filter((tab) => storedTabEngine(workspace, tab) === "herdr")
      .map((tab) => `${engineSessionName(workspace.zellijSessionName, "herdr")}:${tab.zellijTabName}:${tab.zellijPaneId}`)));
    for (const entry of await this.step(() => this.deps.herdr.migrationTerminals())) {
      if (this.stopping || this.now() >= deadline) return;
      if (!saved.has(`${entry.session}:${entry.name}:${entry.paneId}`)) {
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

  private async closePrevious(workspace: TerminalRuntimeWorkspaceState, ref: TerminalRef, name: string, engine: TerminalEngine, seed?: string) {
    await this.closeEngineTab(engineSessionName(workspace.zellijSessionName, engine), name, engine);
    if (seed) await releaseMigrationSeed(this.deps.directory, seed);
    await this.deps.store.clearPreviousEngine(ref, name, engine);
  }

  private async closeEngineTab(session: string, name: string, engine: TerminalEngine): Promise<void> {
    await this.step(async () => {
      if (engine === "zellij" && this.deps.zellij.closeMigrationSource) {
        await this.deps.zellij.closeMigrationSource(session, name);
      } else {
        const adapter = this.deps[engine];
        const ids = await adapter.findTabByInternalName?.(session, name, { includeEnded: true });
        if (ids) await adapter.closeTab!(session, ids.tabId, name);
      }
    });
  }

  private async loadBusy(): Promise<Record<string, Busy>> {
    try {
      const info = await lstat(this.busyPath);
      if (!info.isFile() || info.size > 2 * 1024 * 1024) return {};
      const values = BusyFacts.parse(JSON.parse(await readFile(this.busyPath, "utf8")));
      return Object.fromEntries(Object.entries(values).filter(([, fact]) => this.now() - fact.since <= MIGRATION_RETENTION_MS));
    } catch (error) {
      if (!missing(error)) this.log(error);
      return {};
    }
  }

  private record(result: TerminalMigrationReport, reason: TerminalMigrationReason): void {
    result.reasons[reason] = (result.reasons[reason] ?? 0) + 1;
  }

  private log(error: unknown): void {
    console.warn("[terminal-runtime] engine migration step failed", error instanceof Error ? error.name : "UnknownError");
  }
}
