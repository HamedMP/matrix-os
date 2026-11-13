import { prepareNativeScrollPlugin, queryNativeScroll } from "./native-scroll-bridge.js";
import { execFile as nodeExecFile, spawn as spawnProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, open, realpath as nodeRealpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { spawn as spawnNodePty } from "node-pty";
import { z } from "zod/v4";
import { TerminalPaneActionSchema, type TerminalPaneAction } from "@matrix-os/contracts";
import type {
  ZellijAttachment,
  ZellijObserver,
  ZellijObserverEvent,
  ZellijRuntimeAdapter,
} from "./runtime.js";
import type { RenamedTabCandidate } from "./renamed-tab-recovery.js";
import {
  TERMINAL_RUNTIME_COMMAND_TIMEOUT_MS,
  TERMINAL_RUNTIME_CONTROL_OPERATION_TIMEOUT_MS,
} from "./limits.js";
import { createTerminalRuntimeEnvironment } from "./runtime-environment.js";
import { decodeZellijScreenDump } from "./zellij-screen-dump.js";
import { terminalCommandStateFromPanes, type TerminalCommandState } from "./terminal-command-state.js";
import { terminalCommandResultFromPanes, type TerminalCommandResult } from './terminal-command-state.js';
import { ArchiveTabInventorySchema, ArchivePaneInventorySchema, archivedTabRuntimeIdentity } from "./terminal-ended-tab-archive.js";

const MAX_COMMAND_OUTPUT_BYTES = 5 * 1024 * 1024;
const MAX_SUBSCRIPTION_LINE_BYTES = 1024 * 1024;
const MAX_ATTACHMENT_HANDSHAKE_BYTES = 1024 * 1024;
const STRUCTURED_READINESS_ATTEMPTS = 20;
const SWITCH_SESSION_RECONNECT_SEQUENCE = "\x1b[2J";
const SESSION_NAME = /^matrix-w-[0-9a-f]{32}$/;
const TAB_NAME = /^matrix-tab-[0-9a-f]{32}$/;
const PANE_ID = /^terminal_[0-9]+$/;
const LEGACY_SESSION_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const PaneSchema = z.object({
  id: z.number().int().min(0),
  is_plugin: z.boolean(),
  tab_id: z.number().int().min(0),
  pane_title: z.string().max(128).optional(),
}).passthrough();
const PaneGeometrySchema = PaneSchema.extend({
  pane_x: z.number().int().min(0),
  pane_y: z.number().int().min(0),
  pane_rows: z.number().int().min(1),
  pane_columns: z.number().int().min(1),
  is_floating: z.boolean().optional(),
  is_selectable: z.boolean().optional(),
});
type PaneGeometry = z.infer<typeof PaneGeometrySchema>;
const RenamedTabCandidatesSchema = z.array(z.object({
  internalName: z.string().regex(TAB_NAME),
  displayName: z.string().min(1).max(128),
  tabId: z.number().int().min(0),
  paneId: z.string().regex(PANE_ID).nullable(),
  requireLivePane: z.boolean(),
}).strict()).max(10_000);
const TabSchema = z.object({
  tab_id: z.number().int().min(0),
  name: z.string().max(128),
}).passthrough();
const SubscribeEventSchema = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("pane_update"),
    pane_id: z.string().regex(PANE_ID),
    viewport: z.array(z.string().max(16_384)).max(200),
    scrollback: z.array(z.string().max(16_384)).max(100_000).nullable().optional(),
    is_initial: z.boolean().optional(),
  }).strict(),
  z.object({ event: z.literal("pane_closed"), pane_id: z.string().regex(PANE_ID) }).strict(),
]);

export interface RuntimePty {
  write(data: string | Buffer): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
}

export interface RuntimeSubscriptionProcess {
  close(): Promise<void>;
}

export interface WorkspaceZellijTarget {
  sessionName: string;
  binaryPath: string;
}

export interface WorkspaceZellijLifecycle {
  resolveWorkspaceTarget(logicalSessionName: string): Promise<WorkspaceZellijTarget>;
  ensureWorkspaceSession(
    logicalSessionName: string,
    size: { cols: number; rows: number },
  ): Promise<WorkspaceZellijTarget>;
  deleteWorkspaceSession(logicalSessionName: string): Promise<void>;
}

export interface ZellijCliRuntimeAdapterOptions {
  homePath: string;
  env?: Record<string, string>;
  binaryPath?: string;
  timeoutMs?: number;
  run?: (args: string[], binaryPath?: string) => Promise<string>;
  resolveRealpath?: (path: string) => Promise<string>;
  spawnPty?: (args: string[], options: {
    cwd: string;
    env: Record<string, string>;
    cols: number;
    rows: number;
    binaryPath?: string;
  }) => RuntimePty;
  spawnSubscription?: (
    args: string[],
    onLine: (line: string) => void,
    onExit: (exitCode: number | null) => void,
    binaryPath?: string,
  ) => RuntimeSubscriptionProcess;
  workspaceLifecycle?: WorkspaceZellijLifecycle;
}

export class ZellijCliRuntimeAdapter implements ZellijRuntimeAdapter {
  private readonly homePath: string;
  private readonly binaryPath: string;
  private readonly runCommand: (
    args: string[],
    binaryPath?: string,
    timeoutMs?: number,
  ) => Promise<string>;
  private readonly resolveRealpath: (path: string) => Promise<string>;
  private readonly spawnPtyProcess: NonNullable<ZellijCliRuntimeAdapterOptions["spawnPty"]>;
  private readonly spawnSubscriptionProcess: NonNullable<ZellijCliRuntimeAdapterOptions["spawnSubscription"]>;
  private readonly workspaceLayoutPath: string;
  private readonly workspaceLifecycle?: WorkspaceZellijLifecycle;
  private readonly runtimeEnvironment: Record<string, string>;
  private attachmentOpenChain = Promise.resolve();
  private scrollPluginReady: Promise<void> | null = null;

  constructor(options: ZellijCliRuntimeAdapterOptions) {
    this.homePath = options.homePath;
    this.binaryPath = options.binaryPath ?? "/opt/matrix/bin/zellij";
    this.workspaceLayoutPath = join(options.homePath, "system", "zellij", "runtime-workspace.kdl");
    this.workspaceLifecycle = options.workspaceLifecycle;
    this.runtimeEnvironment = options.env ?? createTerminalRuntimeEnvironment({
      homePath: options.homePath,
      uid: process.getuid?.() ?? 0,
    });
    const currentGenerationRunner = createCommandRunner({
      binaryPath: this.binaryPath,
      cwd: this.homePath,
      env: this.runtimeEnvironment,
      timeoutMs: options.timeoutMs ?? TERMINAL_RUNTIME_COMMAND_TIMEOUT_MS,
    });
    this.runCommand = options.run
      ? ((args, binaryPath) => binaryPath === undefined
          ? options.run!(args)
          : options.run!(args, binaryPath))
      : ((args, binaryPath, timeoutMs) => {
        if (!binaryPath || binaryPath === this.binaryPath) return currentGenerationRunner(args, timeoutMs);
        return createCommandRunner({
          binaryPath,
          cwd: this.homePath,
          env: this.runtimeEnvironment,
          timeoutMs: options.timeoutMs ?? TERMINAL_RUNTIME_COMMAND_TIMEOUT_MS,
        })(args, timeoutMs);
      });
    this.resolveRealpath = options.resolveRealpath ?? nodeRealpath;
    this.spawnPtyProcess = options.spawnPty ?? ((args, spawnOptions) => {
      return spawnNodePty(spawnOptions.binaryPath ?? this.binaryPath, args, {
        name: "xterm-256color",
        cwd: spawnOptions.cwd,
        env: spawnOptions.env,
        cols: spawnOptions.cols,
        rows: spawnOptions.rows,
      });
    });
    this.spawnSubscriptionProcess = options.spawnSubscription ?? ((args, onLine, onExit, binaryPath) => {
      return spawnLineProcess(binaryPath ?? this.binaryPath, args, this.homePath, this.runtimeEnvironment, onLine, onExit);
    });
  }

  async ensureSession(sessionNameInput: string, size = { cols: 120, rows: 36 }): Promise<void> {
    const logicalSessionName = z.string().regex(SESSION_NAME).parse(sessionNameInput);
    if (this.workspaceLifecycle) {
      // The systemd lifecycle does its own invocation-fenced readiness check
      // before returning. Re-probing with `list-panes` scales with every pane
      // in a migrated workspace and can exceed this adapter's fixed timeout
      // even though the owned runtime is already ready.
      await this.workspaceLifecycle.ensureWorkspaceSession(logicalSessionName, size);
      return;
    }
    const sessionName = logicalSessionName;
    if ((await this.listSessions()).includes(sessionName)) return;
    await this.ensureLayout();
    z.object({ cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) }).parse(size);
    await this.run([
      "attach", "--create-background", sessionName,
      "options", "--default-layout", this.workspaceLayoutPath,
    ]);
    await this.waitForSession(sessionName);
  }

  ensureWorkspace(sessionName: string, size: { cols: number; rows: number }): Promise<void> {
    return this.ensureSession(sessionName, size);
  }

  createShellTab(sessionName: string, input: { internalName: string; cwd: string }): Promise<{ tabId: number; paneId: string }> {
    return this.createTab(sessionName, input);
  }

  async prepareShellTabs(sessionNameInput: string, inputs: Array<{
    internalName: string;
    cwd: string;
    command?: string[];
  }>, operationDeadline?: number): Promise<Record<string, { tabId: number; paneId: string }>> {
    const { sessionName, binaryPath } = await this.resolveWorkspaceTarget(sessionNameInput);
    const requested = z.array(z.object({
      internalName: z.string().regex(TAB_NAME),
      cwd: z.string(),
      command: z.array(z.string()).max(1_000).optional(),
    }).strict()).max(10_000).parse(inputs);
    if (new Set(requested.map((input) => input.internalName)).size !== requested.length) {
      throw new Error("Terminal tab names must be unique");
    }
    if (requested.length === 0) return {};

    const tabs = await this.readStructuredJson(
      ["--session", sessionName, "action", "list-tabs", "--json"],
      z.array(TabSchema).max(10_000),
      binaryPath,
      operationDeadline,
    );
    const bootstrap = tabs.find((tab) => tab.name === "matrix-bootstrap");
    const tabsByName = new Map(tabs.map((tab) => [tab.name, tab]));
    const tabIds = new Map(
      requested.flatMap((input) => {
        const tab = tabsByName.get(input.internalName);
        return tab ? [[input.internalName, tab.tab_id] as const] : [];
      }),
    );
    const missing = requested.filter((input) => !tabIds.has(input.internalName));
    const resolvedCwds = new Map(await Promise.all(missing.map(async (input) => [
      input.internalName,
      await this.resolveCwd(input.cwd),
    ] as const)));

    for (const input of missing) {
      const cwd = resolvedCwds.get(input.internalName)!;
      const output = await this.run([
        "--session", sessionName, "action", "new-tab",
        "--name", input.internalName,
        "--cwd", cwd,
        ...(input.command ? ["--", ...input.command] : []),
      ], binaryPath, remainingCommandTimeout(operationDeadline));
      const outputTabId = output.trim();
      const tabId = /^\d+$/.test(outputTabId)
        ? z.coerce.number().int().min(0).parse(outputTabId)
        : await this.waitForTabId(sessionName, input.internalName, binaryPath, operationDeadline);
      tabIds.set(input.internalName, tabId);
    }
    if (bootstrap) {
      await this.run([
        "--session", sessionName, "action", "close-tab", "--tab-id", String(bootstrap.tab_id),
      ], binaryPath, remainingCommandTimeout(operationDeadline));
    }

    const panes = await this.waitForManagedPanes(
      sessionName,
      [...tabIds.values()],
      binaryPath,
      operationDeadline,
    );
    const panesByTab = new Map<number, Array<z.infer<typeof PaneSchema>>>();
    for (const pane of panes) {
      if (pane.is_plugin) continue;
      const tabPanes = panesByTab.get(pane.tab_id) ?? [];
      tabPanes.push(pane);
      panesByTab.set(pane.tab_id, tabPanes);
    }
    const prepared: Record<string, { tabId: number; paneId: string }> = {};
    for (const input of requested) {
      const tabId = tabIds.get(input.internalName);
      if (tabId === undefined) throw new Error("Managed terminal tab failed to report its identifier");
      const managedPanes = panesByTab.get(tabId) ?? [];
      const primaryPane = managedPanes.find((pane) => pane.pane_title === input.internalName)
        ?? managedPanes.toSorted((left, right) => left.id - right.id)[0];
      if (!primaryPane) throw new Error("Managed terminal tab primary pane is unavailable");
      const paneId = `terminal_${primaryPane.id}`;
      if (primaryPane.pane_title !== input.internalName) {
        await this.run([
          "--session", sessionName, "action", "rename-pane", "--pane-id", paneId, input.internalName,
        ], binaryPath, remainingCommandTimeout(operationDeadline));
      }
      prepared[input.internalName] = { tabId, paneId };
    }
    return prepared;
  }

  async stopLegacySessions(namesInput: string[]): Promise<void> {
    const names = z.array(z.string().regex(LEGACY_SESSION_NAME)).max(10_000).parse(namesInput);
    for (const name of names) {
      try { await this.run(["delete-session", name, "--force"]); }
      catch (error) {
        if (!isMissingZellijSessionFailure(error)) throw error;
        console.warn(
          "[terminal-runtime] legacy session already stopped",
          name,
          error instanceof Error ? error.name : "unknown_error",
        );
      }
    }
  }

  async stopWorkspaceSessions(names: string[]): Promise<void> {
    const requested = z.array(z.string().regex(SESSION_NAME)).max(10_000).parse(names);
    if (this.workspaceLifecycle) {
      for (const name of requested) await this.workspaceLifecycle.deleteWorkspaceSession(name);
      return;
    }
    const running = new Set(await this.listSessions());
    for (const name of requested) {
      if (!running.has(name)) continue;
      try { await this.deleteSession(name); } catch (error) { if (!isMissingZellijSessionFailure(error)) throw error; console.warn("[terminal-runtime] workspace session already stopped", error instanceof Error ? error.name : "unknown_error"); }
    }
  }

  async createTab(sessionNameInput: string, input: {
    internalName: string;
    cwd: string;
    command?: string[];
  }): Promise<{ tabId: number; paneId: string }> {
    const internalName = z.string().regex(TAB_NAME).parse(input.internalName);
    await this.resolveCwd(input.cwd);
    const prepared = await this.prepareShellTabs(
      sessionNameInput,
      [{ ...input, internalName }],
      Date.now() + TERMINAL_RUNTIME_CONTROL_OPERATION_TIMEOUT_MS,
    );
    return prepared[internalName]!;
  }

  async openAttachment(sessionNameInput: string, input: {
    paneId: string;
    size: { cols: number; rows: number };
    onData: (data: Uint8Array) => void;
    onExit: (exitCode: number | null) => void;
  }): Promise<ZellijAttachment> {
    const previousOpen = this.attachmentOpenChain;
    const gate = Promise.withResolvers<void>();
    this.attachmentOpenChain = gate.promise;
    await previousOpen;
    try {
      return await this.openAttachmentNow(sessionNameInput, input);
    } finally {
      gate.resolve();
    }
  }

  private async openAttachmentNow(sessionNameInput: string, input: {
    paneId: string;
    size: { cols: number; rows: number };
    onData: (data: Uint8Array) => void;
    onExit: (exitCode: number | null) => void;
  }): Promise<ZellijAttachment> {
    const target = await this.resolveWorkspaceTarget(sessionNameInput);
    const sessionName = z.string().regex(LEGACY_SESSION_NAME).parse(target.sessionName);
    const { binaryPath } = target;
    const paneId = z.string().regex(PANE_ID).parse(input.paneId);
    const paneNumber = Number.parseInt(paneId.slice("terminal_".length), 10);
    const bootstrapName = `matrix-attach-${randomBytes(16).toString("hex")}`;
    const routeDirectory = await mkdtemp(join(tmpdir(), "matrix-zellij-attach-"));
    const routeConfigPath = join(routeDirectory, "config.kdl");
    const routeConfig = [
      'default_mode "normal"',
      "keybinds {",
      "  normal {",
      `    bind "Ctrl Alt Shift F12" { SwitchSession name="${sessionName}" pane_id=${paneNumber}; }`,
      "  }",
      "}",
      "",
    ].join("\n");
    try {
      const routeConfigHandle = await open(routeConfigPath, "wx", 0o600);
      try { await routeConfigHandle.writeFile(routeConfig, "utf8"); } finally { await routeConfigHandle.close(); }
    } catch (error) {
      await removeAttachmentRouteDirectory(routeDirectory);
      throw error;
    }

    let pty: RuntimePty;
    try {
      // Zellij 0.44.3 cannot target a pane on `attach`. A private bootstrap
      // client performs an in-band SwitchSession instead, which is the only
      // path that carries pane_to_focus for that exact client. No routing key
      // is ever written into a customer pane.
      pty = this.spawnPtyProcess(["--config", routeConfigPath, "attach", bootstrapName, "--create"], {
        cwd: this.homePath,
        env: this.runtimeEnvironment,
        cols: input.size.cols,
        rows: input.size.rows,
        binaryPath,
      });
    } catch (error) {
      await removeAttachmentRouteDirectory(routeDirectory);
      throw error;
    }
    const bootstrapReady = Promise.withResolvers<void>();
    const routeReady = Promise.withResolvers<void>();
    const startupFailure = Promise.withResolvers<never>();
    let bootstrapOutputSeen = false;
    let routeRequested = false;
    let reconnectSequenceSeen = false;
    let bound = false;
    let startupRejected = false;
    let handshakeOutput = "";
    const dataDisposable = pty.onData((data) => {
      if (bound) {
        input.onData(new TextEncoder().encode(data));
        return;
      }
      if (!bootstrapOutputSeen) {
        bootstrapOutputSeen = true;
        bootstrapReady.resolve();
        return;
      }
      if (!routeRequested) return;
      handshakeOutput += data;
      if (!startupRejected && Buffer.byteLength(handshakeOutput) > MAX_ATTACHMENT_HANDSHAKE_BYTES) {
        startupRejected = true;
        handshakeOutput = "";
        startupFailure.reject(new Error("Terminal attachment handshake output exceeded limit"));
        return;
      }
      if (!reconnectSequenceSeen) {
        const reconnectOffset = handshakeOutput.indexOf(SWITCH_SESSION_RECONNECT_SEQUENCE);
        if (reconnectOffset < 0) return;
        // Zellij writes this clear-screen sequence from the client process only
        // after its in-band SwitchSession has disconnected from the bootstrap
        // server. The following redraw therefore belongs to this exact PTY's
        // target-session attachment, unlike aggregate list-clients snapshots.
        reconnectSequenceSeen = true;
        handshakeOutput = handshakeOutput.slice(reconnectOffset);
      }
      if (handshakeOutput.length > SWITCH_SESSION_RECONNECT_SEQUENCE.length) {
        routeReady.resolve();
      }
    });
    const exitDisposable = pty.onExit((event) => {
      if (!bound) startupFailure.reject(new Error("Terminal attachment exited during startup"));
      else input.onExit(event.exitCode);
    });
    try {
      await withAttachmentTimeout(
        Promise.race([bootstrapReady.promise, startupFailure.promise]),
        "Terminal attachment bootstrap timed out",
      );
      await withAttachmentTimeout(
        Promise.race([this.waitForAnyClient(bootstrapName, binaryPath), startupFailure.promise]),
        "Terminal attachment bootstrap client timed out",
      );
      routeRequested = true;
      pty.write(Buffer.from("\x1b[24;8~", "latin1"));
      await withAttachmentTimeout(
        Promise.race([routeReady.promise, startupFailure.promise]),
        "Terminal attachment pane binding timed out",
      );
      bound = true;
      if (handshakeOutput) input.onData(new TextEncoder().encode(handshakeOutput));
      handshakeOutput = "";
      pty.resize(input.size.cols, input.size.rows);
    } catch (error) {
      dataDisposable.dispose();
      exitDisposable.dispose();
      pty.kill();
      throw error;
    } finally {
      await this.deleteBootstrapSession(bootstrapName, binaryPath);
      await removeAttachmentRouteDirectory(routeDirectory);
    }
    let closed = false;
    return {
      write: async (data) => {
        if (closed) throw new Error("Terminal attachment closed");
        pty.write(Buffer.from(data));
      },
      resize: async (cols, rows) => { if (!closed) pty.resize(cols, rows); },
      close: async () => {
        if (closed) return;
        closed = true;
        dataDisposable.dispose();
        exitDisposable.dispose();
        pty.kill();
      },
    };
  }

  private async waitForAnyClient(sessionName: string, binaryPath: string): Promise<void> {
    for (let attempt = 0; attempt < STRUCTURED_READINESS_ATTEMPTS; attempt += 1) {
      const output = await this.run(["--session", sessionName, "action", "list-clients"], binaryPath);
      if (output.split("\n").some((line) => /^\s*\d+\s+\S+/.test(line))) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
    throw new Error("Terminal attachment bootstrap client was unavailable");
  }

  private async deleteBootstrapSession(bootstrapName: string, binaryPath: string): Promise<void> {
    try {
      await this.run(["delete-session", bootstrapName, "--force"], binaryPath);
    } catch (error) {
      if (isMissingZellijSessionFailure(error)) return;
      console.error(
        "[terminal-runtime] failed to delete attachment bootstrap session",
        error instanceof Error ? error.name : "unknown_error",
      );
    }
  }

  async writeToPane(sessionNameInput: string, paneIdInput: string, data: Uint8Array): Promise<void> {
    const { sessionName, binaryPath } = await this.resolveWorkspaceTarget(sessionNameInput);
    const paneId = z.string().regex(PANE_ID).parse(paneIdInput);
    await this.run([
      "--session", sessionName, "action", "write-chars", "--pane-id", paneId, "--",
      new TextDecoder().decode(data),
    ], binaryPath);
  }

  async paneAction(
    sessionNameInput: string,
    tabIdInput: number,
    paneIdInput: string,
    actionInput: TerminalPaneAction,
  ): Promise<void> {
    const { sessionName, binaryPath } = await this.resolveWorkspaceTarget(sessionNameInput);
    const tabId = z.number().int().min(0).parse(tabIdInput);
    const paneId = z.string().regex(PANE_ID).parse(paneIdInput);
    const action = TerminalPaneActionSchema.parse(actionInput);
    if (action.type === "split") {
      const createdPaneId = (await this.run([
        "--session", sessionName, "action", "new-pane",
        "--direction", action.direction,
        "--tab-id", String(tabId),
      ], binaryPath)).trim();
      z.string().regex(PANE_ID).parse(createdPaneId);
      return;
    }
    if (action.type === "focus") {
      const panes = await this.readStructuredJson(
        ["--session", sessionName, "action", "list-panes", "--all", "--json"],
        z.array(PaneGeometrySchema).max(10_000),
        binaryPath,
      );
      const targetPaneId = directionalPaneId(panes, tabId, paneId, action.direction);
      if (targetPaneId === paneId) return;
      await this.run(
        ["--session", sessionName, "action", "focus-pane-id", targetPaneId],
        binaryPath,
      );
      return;
    }
    await this.run(terminalPaneActionArgs(sessionName, paneId, action), binaryPath);
  }

  async findTabByInternalNameReadOnly(sessionNameInput: string, internalNameInput: string,
    expected?: { tabId: number | null; paneId: string | null }): Promise<{ tabId: number; paneId: string } | undefined> {
    const { sessionName, binaryPath } = await this.resolveWorkspaceTarget(sessionNameInput);
    const internalName = z.string().regex(TAB_NAME).parse(internalNameInput);
    const deadline = Date.now() + TERMINAL_RUNTIME_COMMAND_TIMEOUT_MS;
    const tabs = await this.readStructuredJson(
      ["--session", sessionName, "action", "list-tabs", "--json"], ArchiveTabInventorySchema, binaryPath,
      deadline,
    );
    const matches = tabs.filter((tab) => tab.name === internalName);
    if (matches.length === 0 && !expected) return undefined;
    if (matches.length > 1) throw new Error("Terminal tab identity is ambiguous");
    const panes = await this.readStructuredJson(
      ["--session", sessionName, "action", "list-panes", "--all", "--json"], ArchivePaneInventorySchema, binaryPath,
      deadline,
    );
    return archivedTabRuntimeIdentity(tabs, panes, internalName, expected);
  }

  async getCommandState(sessionNameInput: string, tabIdInput: number, paneIdInput: string): Promise<TerminalCommandState> {
    return this.readCommandObservation(sessionNameInput, tabIdInput, paneIdInput, terminalCommandStateFromPanes, 'unknown');
  }

  async getCommandResult(sessionName: string, tabId: number, paneId: string): Promise<TerminalCommandResult> {
    return this.readCommandObservation(sessionName, tabId, paneId, terminalCommandResultFromPanes, { state: 'unknown' });
  }

  private async readCommandObservation<T>(sessionNameInput: string, tabIdInput: number, paneIdInput: string,
    project: (value: unknown, tabId: number, paneId: string) => T, unavailable: T): Promise<T> {
    const { sessionName, binaryPath } = await this.resolveWorkspaceTarget(sessionNameInput);
    const tabId = z.number().int().min(0).parse(tabIdInput);
    const paneId = z.string().regex(PANE_ID).parse(paneIdInput);
    try {
      const output = await this.run(
        ["--session", sessionName, "action", "list-panes", "--all", "--json"], binaryPath,
        TERMINAL_RUNTIME_COMMAND_TIMEOUT_MS,
      );
      return project(JSON.parse(output), tabId, paneId);
    } catch (error) {
      console.warn("[terminal-runtime] command state unavailable", error instanceof Error ? error.name : "unknown_error");
      return unavailable;
    }
  }

  async findTabByInternalName(
    sessionNameInput: string,
    internalNameInput: string,
  ): Promise<{ tabId: number; paneId: string } | undefined> {
    const internalName = z.string().regex(TAB_NAME).parse(internalNameInput);
    return (await this.findTabsByInternalName(sessionNameInput, [internalName]))[internalName];
  }

  async findTabsByInternalName(
    sessionNameInput: string,
    internalNamesInput: string[],
  ): Promise<Record<string, { tabId: number; paneId: string }>> {
    const { sessionName, binaryPath } = await this.resolveWorkspaceTarget(sessionNameInput);
    const internalNames = z.array(z.string().regex(TAB_NAME)).max(10_000).parse(internalNamesInput);
    if (new Set(internalNames).size !== internalNames.length) {
      throw new Error("Terminal tab names must be unique");
    }
    if (internalNames.length === 0) return {};
    const requested = new Set(internalNames);
    const tabs = await this.readStructuredJson(
      ["--session", sessionName, "action", "list-tabs", "--json"],
      z.array(TabSchema).max(10_000),
      binaryPath,
    );
    const requestedTabs = tabs.filter((tab) => requested.has(tab.name));
    if (requestedTabs.length === 0) return {};
    const panes = await this.readStructuredJson(
      ["--session", sessionName, "action", "list-panes", "--all", "--json"],
      z.array(PaneSchema).max(10_000),
      binaryPath,
    );
    const found: Record<string, { tabId: number; paneId: string }> = {};
    for (const tab of requestedTabs) {
      const managedPanes = panes.filter((pane) => pane.tab_id === tab.tab_id && !pane.is_plugin);
      const primaryPane = managedPanes.find((pane) => pane.pane_title === tab.name)
        ?? managedPanes.toSorted((left, right) => left.id - right.id)[0];
      if (!primaryPane) throw new Error("Managed terminal tab primary pane is unavailable");
      const paneId = `terminal_${primaryPane.id}`;
      if (primaryPane.pane_title !== tab.name) {
        await this.run(
          ["--session", sessionName, "action", "rename-pane", "--pane-id", paneId, tab.name],
          binaryPath,
        );
      }
      found[tab.name] = { tabId: tab.tab_id, paneId };
    }
    return found;
  }

  /**
   * Repairs tabs an older runtime renamed from their internal name to their display name.
   * Identity requires the stored tab ID, the exact display name, and a managed pane; exited
   * records additionally require their stored pane to be present and not held, and may resume
   * when an interrupted repair already restored the internal name on that tab ID. A failed
   * rename skips only its own candidate.
   */
  async recoverRenamedTabs(
    sessionNameInput: string,
    candidatesInput: RenamedTabCandidate[],
  ): Promise<Record<string, { tabId: number; paneId: string }>> {
    const { sessionName, binaryPath } = await this.resolveWorkspaceTarget(sessionNameInput);
    const candidates = RenamedTabCandidatesSchema.parse(candidatesInput);
    if (candidates.length === 0) return {};
    const tabs = await this.readStructuredJson(
      ["--session", sessionName, "action", "list-tabs", "--json"],
      z.array(TabSchema).max(10_000),
      binaryPath,
    );
    const existingNames = new Set(tabs.map((tab) => tab.name));
    const tabsById = new Map(tabs.map((tab) => [tab.tab_id, tab]));
    const claimedTabIds = new Set<number>();
    const matches = candidates.flatMap((candidate) => {
      const tab = tabsById.get(candidate.tabId);
      if (!tab || claimedTabIds.has(candidate.tabId)) return [];
      // An interrupted earlier repair may already have restored this exited record's internal
      // name on its stored tab ID; resume it under the same live-pane proof without renaming.
      const alreadyRestored = candidate.requireLivePane && tab.name === candidate.internalName;
      if (!alreadyRestored) {
        if (existingNames.has(candidate.internalName)) return [];
        if (tab.name !== candidate.displayName || TAB_NAME.test(tab.name)) return [];
      }
      claimedTabIds.add(candidate.tabId);
      return [{ candidate, alreadyRestored }];
    });
    if (matches.length === 0) return {};
    const panes = await this.readStructuredJson(
      ["--session", sessionName, "action", "list-panes", "--all", "--json"],
      z.array(PaneSchema.extend({ is_held: z.boolean().optional() })).max(10_000),
      binaryPath,
    );
    const recovered: Record<string, { tabId: number; paneId: string }> = {};
    for (const { candidate, alreadyRestored } of matches) {
      const managedPanes = panes.filter((pane) => pane.tab_id === candidate.tabId && !pane.is_plugin);
      const primaryPane = candidate.requireLivePane
        ? managedPanes.find((pane) => `terminal_${pane.id}` === candidate.paneId && pane.is_held !== true)
        : managedPanes.find((pane) => pane.pane_title === candidate.internalName)
          ?? managedPanes.toSorted((left, right) => left.id - right.id)[0];
      if (!primaryPane) continue;
      if (!alreadyRestored) {
        try {
          await this.run(
            ["--session", sessionName, "action", "rename-tab", "--tab-id", String(candidate.tabId), candidate.internalName],
            binaryPath,
          );
        } catch (error) {
          // Keep the repairs that succeeded; this candidate stays renamed and is retried on the next restore.
          console.warn(
            "[terminal-runtime] renamed tab repair failed",
            error instanceof Error ? error.name : "unknown_error",
          );
          continue;
        }
      }
      recovered[candidate.internalName] = { tabId: candidate.tabId, paneId: `terminal_${primaryPane.id}` };
    }
    return recovered;
  }

  async subscribeWorkspace(sessionNameInput: string, input: {
    paneIds: string[];
    onEvent: (event: ZellijObserverEvent) => void;
  }): Promise<ZellijObserver> {
    const { sessionName, binaryPath } = await this.resolveWorkspaceTarget(sessionNameInput);
    const paneIds = z.array(z.string().regex(PANE_ID)).min(1).max(10_000).parse(input.paneIds);
    let eventChain = Promise.resolve();
    let exited = false;
    let closing = false;
    let closePromise: Promise<void> | undefined;
    const args = ["--session", sessionName, "subscribe", "--pane-id", ...paneIds];
    // `--scrollback` accepts an optional variadic value, so keep it last. If it
    // precedes pane selectors clap can consume those selectors as values.
    args.push("--format", "json", "--ansi", "--scrollback");
    const onLine = (line: string) => {
      if (closing) return;
      if (Buffer.byteLength(line) > MAX_SUBSCRIPTION_LINE_BYTES) return;
      const parsed = SubscribeEventSchema.safeParse(safeJson(line));
      if (!parsed.success) {
        console.error("[terminal-runtime] rejected invalid Zellij observer event", parsed.error.issues.map((issue) => issue.path.join(".")));
        return;
      }
      eventChain = eventChain.then(async () => {
        if (parsed.data.event === "pane_closed") {
          input.onEvent({ type: "pane-closed", paneId: parsed.data.pane_id });
          return;
        }
        const dump = await this.run([
          "--session", sessionName, "action", "dump-screen", "--pane-id", parsed.data.pane_id, "--full", "--ansi",
        ], binaryPath);
        const ansi = decodeZellijScreenDump(dump, parsed.data.scrollback);
        const fullLines = ansi.split(/\r?\n/);
        const scrollback = parsed.data.scrollback ?? fullLines.slice(0, Math.max(0, fullLines.length - parsed.data.viewport.length));
        input.onEvent({
          type: "pane-update",
          paneId: parsed.data.pane_id,
          ansi,
          viewport: parsed.data.viewport,
          scrollback,
        });
      }).catch((error: unknown) => {
        console.error("[terminal-runtime] Zellij observer update failed", error);
      });
    };
    const onExit = (exitCode: number | null) => {
      exited = true;
      if (!closing && exitCode !== 0 && exitCode !== null) {
        console.error("[terminal-runtime] Zellij observer exited unexpectedly", exitCode);
      }
    };
    const process = binaryPath === this.binaryPath
      ? this.spawnSubscriptionProcess(args, onLine, onExit)
      : this.spawnSubscriptionProcess(args, onLine, onExit, binaryPath);
    return {
      get closed() { return closing || exited; },
      close: () => {
        closing = true;
        closePromise ??= (async () => {
          try { await process.close(); }
          finally { await eventChain; }
        })();
        return closePromise;
      },
    };
  }

  async renameTab(sessionNameInput: string, tabId: number, nameInput: string): Promise<void> {
    const { sessionName, binaryPath } = await this.resolveWorkspaceTarget(sessionNameInput);
    const name = z.string().min(1).max(120).parse(nameInput);
    await this.run(["--session", sessionName, "action", "rename-tab", "--tab-id", String(tabId), name], binaryPath);
  }

  async closeTab(sessionNameInput: string, tabId: number): Promise<void> {
    const { sessionName, binaryPath } = await this.resolveWorkspaceTarget(sessionNameInput);
    await this.run(["--session", sessionName, "action", "close-tab", "--tab-id", String(tabId)], binaryPath);
  }

  async deleteSession(sessionNameInput: string): Promise<void> {
    const logicalSessionName = z.string().regex(SESSION_NAME).parse(sessionNameInput);
    if (this.workspaceLifecycle) {
      await this.workspaceLifecycle.deleteWorkspaceSession(logicalSessionName);
      return;
    }
    await this.run(["delete-session", logicalSessionName, "--force"]);
  }

  async scrollState(sessionNameInput: string, paneId: string, line?: number) {
    const { sessionName, binaryPath } = await this.resolveWorkspaceTarget(sessionNameInput);
    this.scrollPluginReady ??= prepareNativeScrollPlugin(this.homePath, this.runtimeEnvironment)
      .catch((error: unknown) => { this.scrollPluginReady = null; throw error; });
    await this.scrollPluginReady;
    return queryNativeScroll({ sessionName, paneId, line,
      run: (args, timeoutMs) => this.runCommand(args, binaryPath, timeoutMs),
    });
  }

  async resizeSession(sessionNameInput: string, size: { cols: number; rows: number }): Promise<void> {
    z.string().regex(SESSION_NAME).parse(sessionNameInput);
    const parsed = z.object({ cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) }).parse(size);
    // Detached workspaces acquire their effective grid from hard-size
    // attachments. The canonical size remains persisted by the runtime.
    void parsed;
  }

  private async listSessions(): Promise<string[]> {
    try {
      return (await this.run(["list-sessions", "--no-formatting"]))
        .split(/\r?\n/)
        .filter((line) => !/\bEXITED\b/i.test(line))
        .map((line) => line.trim().split(/\s+/)[0] ?? "")
        .filter((name) => SESSION_NAME.test(name));
    } catch (error) {
      if (isMissingZellijSessionFailure(error)) return [];
      console.warn(
        "[terminal-runtime] failed to list Zellij sessions",
        error instanceof Error ? error.name : "unknown_error",
      );
      throw error;
    }
  }

  private async resolveWorkspaceTarget(sessionNameInput: string): Promise<WorkspaceZellijTarget> {
    const logicalSessionName = z.string().regex(SESSION_NAME).parse(sessionNameInput);
    return this.workspaceLifecycle?.resolveWorkspaceTarget(logicalSessionName) ?? {
      sessionName: logicalSessionName,
      binaryPath: this.binaryPath,
    };
  }

  private async waitForSession(sessionName: string, binaryPath = this.binaryPath): Promise<void> {
    const deadline = Date.now() + 10_000;
    let loggedFailure = false;
    while (Date.now() < deadline) {
      try {
        await this.run(["--session", sessionName, "action", "list-panes", "--json"], binaryPath);
        return;
      } catch (error) {
        if (!loggedFailure) {
          console.warn(
            "[terminal-runtime] waiting for Zellij workspace",
            error instanceof Error ? error.name : "unknown_error",
          );
          loggedFailure = true;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
    }
    throw new Error("Terminal workspace failed to start");
  }

  private async ensureLayout(): Promise<void> {
    const content = 'layout {\n  tab name="matrix-bootstrap" focus=true {\n    pane\n  }\n}\n';
    await mkdir(join(this.homePath, "system", "zellij"), { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.workspaceLayoutPath}.${process.pid}.tmp`;
    const handle = await open(temporaryPath, "wx", 0o600);
    try { await handle.writeFile(content, "utf8"); } finally { await handle.close(); }
    await rename(temporaryPath, this.workspaceLayoutPath);
    await chmod(this.workspaceLayoutPath, 0o600);
  }

  private async resolveCwd(cwd: string): Promise<string> {
    if (cwd === "") return this.resolveRealpath(this.homePath);
    const parsed = z.string().max(4096)
      .refine((value) => !value.startsWith("/") && value.split("/").every((part) => part && part !== "." && part !== ".."))
      .parse(cwd);
    const [canonicalHome, canonicalCwd] = await Promise.all([
      this.resolveRealpath(this.homePath),
      this.resolveRealpath(join(this.homePath, parsed)),
    ]);
    const fromHome = relative(canonicalHome, canonicalCwd);
    if (fromHome === ".." || fromHome.startsWith(`..${sep}`) || isAbsolute(fromHome)) {
      throw new Error("Terminal cwd must stay within Matrix home");
    }
    return canonicalCwd;
  }

  private run(args: string[], binaryPath = this.binaryPath, timeoutMs?: number): Promise<string> {
    return binaryPath === this.binaryPath
      ? this.runCommand(args, undefined, timeoutMs)
      : this.runCommand(args, binaryPath, timeoutMs);
  }

  private async readStructuredJson<T>(
    args: string[],
    schema: z.ZodType<T>,
    binaryPath = this.binaryPath,
    operationDeadline?: number,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        const output = (await this.run(
          args,
          binaryPath,
          remainingCommandTimeout(operationDeadline),
        )).trim();
        const arrayStart = output.indexOf("[");
        const objectStart = output.indexOf("{");
        const start = arrayStart < 0
          ? objectStart
          : objectStart < 0
            ? arrayStart
            : Math.min(arrayStart, objectStart);
        const end = Math.max(output.lastIndexOf("]"), output.lastIndexOf("}"));
        if (start < 0 || end < start) {
          throw new Error("Zellij structured command returned non-JSON output");
        }
        return schema.parse(JSON.parse(output.slice(start, end + 1)));
      } catch (error) {
        lastError = error;
        await new Promise<void>((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Zellij structured command failed");
  }

  private async waitForManagedPanes(
    sessionName: string,
    tabIds: number[],
    binaryPath = this.binaryPath,
    operationDeadline?: number,
  ): Promise<Array<z.infer<typeof PaneSchema>>> {
    const requested = new Set(tabIds);
    for (let attempt = 0; attempt < STRUCTURED_READINESS_ATTEMPTS; attempt += 1) {
      const panes = await this.readStructuredJson(
        ["--session", sessionName, "action", "list-panes", "--all", "--json"],
        z.array(PaneSchema).max(10_000),
        binaryPath,
        operationDeadline,
      );
      const ready = new Set(panes.filter((pane) => !pane.is_plugin).map((pane) => pane.tab_id));
      if ([...requested].every((tabId) => ready.has(tabId))) return panes;
      await new Promise<void>((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
    throw new Error("Managed terminal tabs must each contain a pane");
  }

  private async waitForTabId(
    sessionName: string,
    internalName: string,
    binaryPath = this.binaryPath,
    operationDeadline?: number,
  ): Promise<number> {
    for (let attempt = 0; attempt < STRUCTURED_READINESS_ATTEMPTS; attempt += 1) {
      const tabs = await this.readStructuredJson(
        ["--session", sessionName, "action", "list-tabs", "--json"],
        z.array(TabSchema).max(10_000),
        binaryPath,
        operationDeadline,
      );
      const tab = tabs.find((candidate) => candidate.name === internalName);
      if (tab) return tab.tab_id;
      await new Promise<void>((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
    throw new Error("Managed terminal tab failed to report its identifier");
  }
}

function terminalPaneActionArgs(
  sessionName: string,
  paneId: string,
  action: Exclude<TerminalPaneAction, { type: "split" | "focus" }>,
): string[] {
  const prefix = ["--session", sessionName, "action"];
  switch (action.type) {
    case "resize": return [...prefix, "resize", "increase", action.direction, "--pane-id", paneId];
    case "fullscreen": return [...prefix, "toggle-fullscreen", "--pane-id", paneId];
    case "scroll": return [
      ...prefix,
      action.edge === "top" ? "scroll-to-top" : "scroll-to-bottom",
      "--pane-id",
      paneId,
    ];
    case "close": return [...prefix, "close-pane", "--pane-id", paneId];
  }
}

function directionalPaneId(
  panes: PaneGeometry[],
  tabId: number,
  paneId: string,
  direction: "left" | "right" | "up" | "down",
): string {
  const sourceId = Number(paneId.slice("terminal_".length));
  const source = panes.find((pane) => !pane.is_plugin && pane.tab_id === tabId && pane.id === sourceId);
  if (!source) throw new Error("Terminal pane unavailable");
  const horizontal = direction === "left" || direction === "right";
  const sourcePrimary = horizontal
    ? source.pane_x + source.pane_columns / 2
    : source.pane_y + source.pane_rows / 2;
  const sourceSecondary = horizontal
    ? source.pane_y + source.pane_rows / 2
    : source.pane_x + source.pane_columns / 2;
  const candidates = panes.filter((pane) => {
    if (
      pane.is_plugin
      || pane.tab_id !== tabId
      || pane.id === source.id
      || pane.is_floating === true
      || pane.is_selectable === false
    ) return false;
    const primary = horizontal
      ? pane.pane_x + pane.pane_columns / 2
      : pane.pane_y + pane.pane_rows / 2;
    return direction === "left" || direction === "up"
      ? primary < sourcePrimary
      : primary > sourcePrimary;
  });
  candidates.sort((left, right) => {
    const score = (pane: PaneGeometry): [number, number, number] => {
      const primary = horizontal
        ? pane.pane_x + pane.pane_columns / 2
        : pane.pane_y + pane.pane_rows / 2;
      const secondary = horizontal
        ? pane.pane_y + pane.pane_rows / 2
        : pane.pane_x + pane.pane_columns / 2;
      return [Math.abs(primary - sourcePrimary), Math.abs(secondary - sourceSecondary), pane.id];
    };
    const leftScore = score(left);
    const rightScore = score(right);
    return leftScore[0] - rightScore[0]
      || leftScore[1] - rightScore[1]
      || leftScore[2] - rightScore[2];
  });
  return candidates[0] ? `terminal_${candidates[0].id}` : paneId;
}

function createCommandRunner(options: {
  binaryPath: string;
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
}): (args: string[], timeoutMs?: number) => Promise<string> {
  return (args, timeoutMs) => new Promise((resolve, reject) => {
    const child = nodeExecFile(options.binaryPath, args, {
      cwd: options.cwd,
      env: options.env,
      timeout: timeoutMs ?? options.timeoutMs,
      maxBuffer: MAX_COMMAND_OUTPUT_BYTES,
    }, (error, stdout, stderr) => {
      if (error) {
        const failure = new Error("Terminal runtime command failed") as Error & { stderr?: string };
        const diagnostic = String(stderr);
        if (diagnostic) failure.stderr = diagnostic;
        reject(failure);
      } else resolve(String(stdout));
    });
    // `zellij pipe` otherwise waits forever for stdin even after replying.
    if (args[2] === "pipe") child?.stdin?.end();
  });
}

function remainingCommandTimeout(operationDeadline?: number): number | undefined {
  if (operationDeadline === undefined) return undefined;
  const remaining = operationDeadline - Date.now();
  if (remaining <= 0) throw new Error("Terminal runtime operation timed out");
  return Math.min(TERMINAL_RUNTIME_COMMAND_TIMEOUT_MS, remaining);
}

async function withAttachmentTimeout<T>(operation: Promise<T>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(message)),
          TERMINAL_RUNTIME_CONTROL_OPERATION_TIMEOUT_MS,
        );
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function removeAttachmentRouteDirectory(directory: string): Promise<void> {
  try {
    await rm(directory, { recursive: true, force: true });
  } catch (error) {
    console.error(
      "[terminal-runtime] failed to delete attachment routing files",
      error instanceof Error ? error.name : "unknown_error",
    );
  }
}

function isMissingZellijSessionFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const stderr = (error as Error & { stderr?: unknown }).stderr;
  return typeof stderr === "string" && /(?:no active zellij sessions found|\bsession\b.*\b(?:not found|does not exist)\b)/i.test(stderr);
}

function spawnLineProcess(
  binaryPath: string,
  args: string[],
  cwd: string,
  env: Record<string, string>,
  onLine: (line: string) => void,
  onExit: (exitCode: number | null) => void,
): RuntimeSubscriptionProcess {
  const child = spawnProcess(binaryPath, args, { cwd, env, stdio: ["ignore", "pipe", "ignore"] });
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    if (Buffer.byteLength(buffer) > MAX_SUBSCRIPTION_LINE_BYTES * 2) {
      buffer = "";
      return;
    }
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) if (line) onLine(line);
  });
  child.once("exit", onExit);
  return {
    close: async () => {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 2_000);
        timer.unref();
        child.once("exit", () => { clearTimeout(timer); resolve(); });
      });
    },
  };
}

function safeJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch (error) {
    console.warn(
      "[terminal-runtime] rejected malformed Zellij observer JSON",
      error instanceof Error ? error.name : "unknown_error",
    );
    return null;
  }
}
