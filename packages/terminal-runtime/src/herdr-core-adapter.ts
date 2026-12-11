// Runs Matrix workspaces on herdr-core (spec 2772 A2, E1, E6). It speaks the
// same adapter contract as the Zellij adapter, so the runtime, store and the
// gateway's `/api/terminal/workspaces` and `/ws/terminal/tab` stay unchanged.
//
// Mapping: a workspace is a label (`matrix.workspace=<session>`), a tab is one
// herdr terminal labelled `matrix.tab=<internal name>` and `matrix.owner=matrix`.
// Unlabelled terminals (the owner's own Herdr sessions) are never touched.
import { realpath } from "node:fs/promises";
import { createConnection } from "node:net";
import { hostname } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { z } from "zod/v4";
import { agentWireFactsFromHc, herdrTerminalLocationFromLabels, identifyAgent, type TerminalAgentWireFacts } from "@matrix-os/contracts/terminal-agent-status";
import { createAgentScreenFallback, type ScreenFallbackCandidate } from "./agent-detection/screen-fallback.js";
import { createAgentLimitWatch, type AgentLimitCandidate } from "./agent-detection/limit-watch.js";

/** The S4 screen-manifest fallback stays off until it has run on real agents: MATRIX_TERMINAL_SCREEN_DETECTION=1. */
const SCREEN_CACHE_MS = 1_000;
const SCREEN_CACHE_MAX = 256;

function screenDetectionEnabled(): boolean {
  return process.env.MATRIX_TERMINAL_SCREEN_DETECTION === "1";
}
import { HcCallError, type HcConnection, type HcSocket, type HcStream } from "@matrix-os/herdr-core-client/client";
import { TerminalRuntimeError } from "./errors.js";
import {
  connectHerdrCore,
  ensureHerdrCore,
  HerdrCoreUnavailableError,
  type EnsureHerdrCoreOptions,
  type HerdrCoreMode,
} from "./herdr-core-service.js";
import {
  HERDR_LABEL,
  herdrAddressFromPaneId,
  herdrAddressToTabId,
  herdrPaneId,
  herdrTabIdToAddress,
  isHerdrSessionName,
  isMatrixTerminal,
  matrixTabLabels,
  MATRIX_OWNER_VALUE,
} from "./herdr-labels.js";
import { HC_STREAMS_PER_CONNECTION, HcStreamPool, type HcStreamLease } from "./herdr-stream-pool.js";
import type { HerdrAgentFact, HerdrStatusFact } from "./agent-status.js";
import { createOscCwdReader } from "./osc-cwd.js";
import type { ZellijAttachment, ZellijObserver, ZellijObserverEvent, ZellijOperationOptions, ZellijRuntimeAdapter } from "./runtime.js";

const CALL_TIMEOUT_MS = 5_000;
// Allow one gateway polling interval for a shell report. Then use the OS sample,
// which also follows shells with no integration or an attached viewer.
const OSC_CWD_FRESH_MS = 1_500;
/** Scrollback the core replays on attach; the client keeps its own buffer. */
const ATTACH_HISTORY_LINES = 2_000;
const READ_FULL_LINES = 10_000;
/** Exit addresses remembered per observer, to report each once. */
const MAX_REPORTED_EXITS = 2_048;
const MAX_EVENT_LINE_BYTES = 4 * 1024 * 1024;
const MAX_OPEN_STREAMS = 256;
/** Workspace lists read at once by statuses(). */
const STATUS_READ_CONCURRENCY = 8;

const LabelsSchema = z.record(z.string().max(128), z.string().max(1_024)).nullable().optional().catch(null);
const TerminalSchema = z.object({
  address: z.string().max(64),
  state: z.enum(["live", "finished"]).optional().catch(undefined),
  exit_code: z.number().int().nullable().optional().catch(null),
  finished_ms: z.number().nullable().optional().catch(null),
  cols: z.number().int().min(0).max(65_535).optional().catch(undefined),
  rows: z.number().int().min(0).max(65_535).optional().catch(undefined),
  labels: LabelsSchema,
  foreground: z.object({ cwd: z.string().max(4096) }).nullish().catch(null),
  status: z.object({
    state: z.string().max(32),
    msg: z.string().max(4_096).nullable().optional().catch(undefined),
  }).nullable().optional().catch(null),
  status_ms: z.number().int().min(0).nullable().optional().catch(null),
  turn: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().catch(undefined),
});
type HerdrTerminal = z.infer<typeof TerminalSchema>;
// No count bound: tabs are uncapped (spec 2772 E4), and a workspace that cannot be
// listed cannot be observed or cleaned up. The core's frame (16 MiB) and event line
// (MAX_EVENT_LINE_BYTES) limits bound what is read.
const ListSchema = z.object({ terminals: z.array(z.unknown()) });
const RunSchema = z.object({ address: z.string().max(64) });
const ReadSchema = z.object({ text: z.string() });
const EventSchema = z.object({
  type: z.string().max(32),
  terminal: z.string().max(64),
  data: z.record(z.string(), z.unknown()).catch({}),
});

function terminals(result: unknown): HerdrTerminal[] {
  const list = ListSchema.parse(result);
  const parsed: HerdrTerminal[] = [];
  for (const raw of list.terminals) {
    const terminal = TerminalSchema.safeParse(raw);
    // E6: only Matrix's own terminals, and never another machine's (`vps/t3`).
    if (terminal.success && isMatrixTerminal(terminal.data.labels) && !terminal.data.address.includes("/")) {
      parsed.push(terminal.data);
    }
  }
  return parsed;
}

/** Like `terminals`, keeping each record as the core sent it for agent facts. */
function rawMatrixTerminals(result: unknown): Array<{ terminal: HerdrTerminal; raw: unknown }> {
  const list = ListSchema.parse(result);
  const parsed: Array<{ terminal: HerdrTerminal; raw: unknown }> = [];
  for (const raw of list.terminals) {
    const terminal = TerminalSchema.safeParse(raw);
    if (terminal.success && isMatrixTerminal(terminal.data.labels) && !terminal.data.address.includes("/")) {
      parsed.push({ terminal: terminal.data, raw });
    }
  }
  return parsed;
}

function isFinished(terminal: HerdrTerminal): boolean {
  return terminal.state === "finished" || terminal.finished_ms != null;
}

function locate(terminal: HerdrTerminal): { tabId: number; paneId: string } | undefined {
  const tabId = herdrAddressToTabId(terminal.address);
  const paneId = herdrPaneId(terminal.address);
  return tabId === undefined || paneId === undefined ? undefined : { tabId, paneId };
}

function requireAddress(paneId: string): string {
  const address = herdrAddressFromPaneId(paneId);
  if (!address) throw new TerminalRuntimeError("not_found");
  return address;
}

function notFound(error: unknown): boolean {
  return error instanceof HcCallError && (error.kind === "not_found" || error.kind === "unknown_terminal");
}

export interface HerdrCoreRuntimeAdapterOptions {
  socketPath: string;
  /** Matrix home: tab cwds are relative to it and must stay inside it. */
  homePath: string;
  mode: HerdrCoreMode;
  /** Injectable for failure tests only. */
  openSocket?: (path: string) => HcSocket;
  callTimeoutMs?: number;
}

export class HerdrCoreRuntimeAdapter implements ZellijRuntimeAdapter {
  private connecting: Promise<HcConnection> | null = null;
  private current: HcConnection | null = null;
  /** Open attachments by address, so input without a viewer reuses one. Bounded by the pool's MAX_OPEN_STREAMS. */
  private readonly streams = new Map<string, {
    stream: HcStream; binding: string;
    /** The core connection that checked the terminal's labels; a later connection may be another core. */
    verifiedOn: HcConnection | null;
    currentCwd(at: number): string | undefined;
    invalidate(): void;
  }>();
  /** Attachments spread over connections, since one connection carries only 32 streams. */
  private readonly attachPool: HcStreamPool;
  private readonly timeoutMs: number;

  constructor(private readonly options: HerdrCoreRuntimeAdapterOptions) {
    this.timeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
    this.attachPool = new HcStreamPool({
      dial: () => this.dial(),
      maxConnections: Math.ceil(MAX_OPEN_STREAMS / HC_STREAMS_PER_CONNECTION),
    });
  }

  private openSocket(path: string): HcSocket {
    if (this.options.openSocket) return this.options.openSocket(path);
    const socket = createConnection(path);
    socket.setNoDelay(true);
    return socket;
  }

  /**
   * Dials the core. A managed core that is not listening is started first, so
   * restore and terminal creation never wait on a status poll; the owner's own
   * core (self-host) is never started.
   */
  private async dial(): Promise<HcConnection> {
    const options: EnsureHerdrCoreOptions = {
      socketPath: this.options.socketPath,
      mode: this.options.mode,
      openSocket: (path) => this.openSocket(path),
      timeoutMs: this.timeoutMs,
    };
    try {
      return await connectHerdrCore(options);
    } catch (error: unknown) {
      // Not running: start it. Another version (the previous bundle's core): restart it onto the pinned one.
      if (!this.options.mode.managed || !(error instanceof HerdrCoreUnavailableError)
        || (error.reason !== "not_running" && !error.otherVersion)) throw error;
    }
    await ensureHerdrCore(options);
    return connectHerdrCore(options);
  }

  private async connection(): Promise<HcConnection> {
    if (this.current) return this.current;
    this.connecting ??= this.dial().then((connection) => {
      this.current = connection;
      connection.onDisconnect(() => {
        if (this.current === connection) this.current = null;
      });
      return connection;
    }).finally(() => { this.connecting = null; });
    try {
      return await this.connecting;
    } catch (error: unknown) {
      console.warn("[terminal-runtime] herdr-core connect failed:", error instanceof Error ? error.name : "UnknownError");
      throw new TerminalRuntimeError("unavailable");
    }
  }

  private async leaseStream(): Promise<HcStreamLease> {
    try {
      return await this.attachPool.lease();
    } catch (error: unknown) {
      if (error instanceof TerminalRuntimeError) throw error;
      console.warn("[terminal-runtime] herdr-core connect failed:", error instanceof Error ? error.name : "UnknownError");
      throw new TerminalRuntimeError("unavailable");
    }
  }

  private async call(method: string, params: Record<string, unknown>): Promise<unknown> {
    const connection = await this.connection();
    try {
      return await connection.call(method, params, this.timeoutMs);
    } catch (error: unknown) {
      if (error instanceof HcCallError) throw error;
      console.warn("[terminal-runtime] herdr-core call failed:", method, error instanceof Error ? error.name : "UnknownError");
      throw new TerminalRuntimeError("unavailable");
    }
  }

  private async listWorkspace(sessionName: string, extra: Record<string, string> = {}, all = false): Promise<HerdrTerminal[]> {
    return terminals(await this.call("terminal.list", {
      all,
      labels: { [HERDR_LABEL.owner]: MATRIX_OWNER_VALUE, [HERDR_LABEL.workspace]: sessionName, ...extra },
    }));
  }

  /** The same rule as the Zellij adapter: home-relative, resolved, never outside Matrix home. */
  private async resolveCwd(cwd: string): Promise<string> {
    const home = await realpath(this.options.homePath);
    if (cwd === "") return home;
    if (cwd.length > 4_096 || cwd.startsWith("/") || !cwd.split("/").every((part) => part && part !== "." && part !== "..")) {
      throw new TerminalRuntimeError("invalid_request");
    }
    const resolved = await realpath(join(home, cwd));
    const fromHome = relative(home, resolved);
    if (fromHome === ".." || fromHome.startsWith(`..${sep}`) || isAbsolute(fromHome)) {
      throw new TerminalRuntimeError("invalid_request");
    }
    return resolved;
  }

  /** Workspaces are labels; there is nothing to start beyond the core itself (see `dial`). */
  async ensureSession(): Promise<void> {
    await this.connection();
  }

  async createTab(sessionName: string, input: {
    internalName: string;
    cwd: string;
    nativeHost?: import("@matrix-os/contracts").TerminalNativeHostRef;
    command?: string[];
    migration?: true;
  }, options: ZellijOperationOptions = {}): Promise<{ tabId: number; paneId: string }> {
    // Managed native launches move to herdr facts in A3; refuse rather than run them unmanaged.
    if (input.nativeHost) throw new TerminalRuntimeError("unavailable");
    const cwd = await this.resolveCwd(input.cwd);
    await options.observeLaunchCwd?.(cwd);
    const result = RunSchema.parse(await this.call("terminal.run", {
      argv: input.command ?? [],
      cwd,
      labels: { ...matrixTabLabels(sessionName, input.internalName), ...(input.migration ? { "matrix.migration": "zellij" } : {}) },
      no_parent: true,
      no_notify: true,
      outlive_parent: true,
    }));
    const located = locate({ address: result.address, labels: null });
    if (!located) throw new TerminalRuntimeError("failed");
    return located;
  }

  createMigrationTab(session: string, input: { internalName: string; cwd: string; command?: string[] }) {
    return this.createTab(session, { ...input, migration: true });
  }

  async migrationTerminals(): Promise<Array<{ session: string; name: string; tabId: number; paneId: string }>> {
    const listed = terminals(await this.call("terminal.list", {
      all: true, labels: { [HERDR_LABEL.owner]: MATRIX_OWNER_VALUE, "matrix.migration": "zellij" },
    }));
    return listed.flatMap((terminal) => {
      const session = terminal.labels?.[HERDR_LABEL.workspace];
      const name = terminal.labels?.[HERDR_LABEL.tab];
      const ids = locate(terminal);
      return session && isHerdrSessionName(session) && name && /^matrix-tab-[a-f0-9]{32}$/.test(name) && ids
        ? [{ session, name, ...ids }] : [];
    });
  }

  /** The tab's live terminal; with `includeEnded`, a finished one too (live first), so deletion can remove it. */
  async findTabByInternalName(sessionName: string, internalName: string, options: { includeEnded?: boolean } = {}): Promise<{ tabId: number; paneId: string } | undefined> {
    const listed = await this.listWorkspace(sessionName, { [HERDR_LABEL.tab]: internalName }, options.includeEnded === true);
    const found = listed.find((terminal) => !isFinished(terminal)) ?? (options.includeEnded ? listed[0] : undefined);
    return found ? locate(found) : undefined;
  }

  /** Read-only lookup for archiving ended tabs; herdr lookups never change state. */
  async findTabByInternalNameReadOnly(sessionName: string, internalName: string): Promise<{ tabId: number; paneId: string } | undefined> {
    return this.findTabByInternalName(sessionName, internalName);
  }

  async findTabsByInternalName(sessionName: string, internalNames: string[]): Promise<Record<string, { tabId: number; paneId: string }>> {
    const wanted = new Set(internalNames);
    const found: Record<string, { tabId: number; paneId: string }> = {};
    for (const terminal of await this.listWorkspace(sessionName)) {
      const name = terminal.labels?.[HERDR_LABEL.tab];
      if (!name || !wanted.has(name) || isFinished(terminal) || found[name]) continue;
      const located = locate(terminal);
      if (located) found[name] = located;
    }
    return found;
  }

  /**
   * The exit of a tab whose program finished while nobody observed it, from
   * the finished terminal carrying the tab's labels. Undefined when the core
   * holds no finished terminal for the tab: it is still running, or it is gone.
   */
  async endedTabExit(sessionName: string, internalName: string): Promise<{ exitCode: number | null } | undefined> {
    const listed = await this.listWorkspace(sessionName, { [HERDR_LABEL.tab]: internalName }, true);
    if (listed.some((terminal) => !isFinished(terminal))) return undefined;
    const ended = listed.at(-1);
    return ended ? { exitCode: ended.exit_code ?? null } : undefined;
  }

  /**
   * Ends the program and, with `remove`, drops the finished terminal. It
   * returns only once the core confirms the outcome: gone for `remove`
   * (Delete), finished or gone otherwise (Close). A terminal the core kept is
   * a failure, so the runtime keeps the tab's record and the owner can retry.
   */
  private async end(address: string, remove = true): Promise<void> {
    for (const method of remove ? ["terminal.kill", "terminal.rm"] : ["terminal.kill"]) {
      try {
        await this.call(method, { terminal: address });
      } catch (error: unknown) {
        // Already ended or removed is the outcome we want; the check below decides.
        if (!(error instanceof HcCallError)) throw error;
        if (!notFound(error) && error.kind !== "finished" && error.kind !== "not_finished") {
          console.warn("[terminal-runtime] herdr-core", method, "refused:", error.kind);
        }
      }
    }
    const left = await this.call("terminal.get", { terminal: address }).then((result) => TerminalSchema.safeParse(result), (error: unknown) => {
      if (notFound(error)) return null;
      throw error;
    });
    if (left && (remove || !(left.success && isFinished(left.data)))) throw new TerminalRuntimeError("failed");
  }

  /**
   * Ends a tab's terminal only while the address still carries this
   * workspace's and this tab's labels (E6). A saved address that now names
   * another tab, or the owner's own terminal, is left alone: this tab's
   * terminal is already gone. One `terminal.get`, never the workspace's list,
   * so a failed launch is rolled back at any workspace size.
   */
  private async endOwn(sessionName: string, tabId: number, internalName: string | undefined, remove: boolean): Promise<void> {
    if (!internalName) throw new TerminalRuntimeError("failed");
    const address = herdrTabIdToAddress(tabId);
    try {
      await this.ownTerminal(sessionName, `terminal_${tabId}`, internalName);
    } catch (error: unknown) {
      if (error instanceof TerminalRuntimeError && error.code === "not_found") return;
      throw error;
    }
    if (remove) this.dropStream(address);
    await this.end(address, remove);
  }

  async closeTab(sessionName: string, tabId: number, internalName?: string): Promise<void> {
    await this.endOwn(sessionName, tabId, internalName, true);
  }

  /** Close ends the tab's program; the core's `finished` event then runs the canonical exit. Other pane actions are Zellij's. */
  async paneAction(sessionName: string, tabId: number, _paneId: string, action: { type: string }, internalName?: string): Promise<void> {
    if (action.type !== "close") throw new TerminalRuntimeError("unavailable");
    await this.endOwn(sessionName, tabId, internalName, false);
  }

  async deleteSession(sessionName: string): Promise<void> {
    for (const terminal of await this.listWorkspace(sessionName, {}, true)) {
      this.dropStream(terminal.address);
      await this.end(terminal.address);
    }
  }

  /** Closes the address's open stream and tells its viewer, which a local close alone does not. */
  private dropStream(address: string): void {
    const open = this.streams.get(address);
    this.streams.delete(address);
    open?.invalidate();
  }

  /**
   * The terminal at a saved pane id, only while its labels still name this
   * workspace's tab. A stale pane id can name the owner's own terminal or
   * another tab; that one is never read, attached or typed into (E6).
   */
  private async ownTerminal(sessionName: string, paneId: string, internalName: string | undefined): Promise<HerdrTerminal> {
    const address = requireAddress(paneId);
    const got = TerminalSchema.safeParse(await this.call("terminal.get", { terminal: address }).catch((error: unknown) => {
      if (notFound(error)) return null;
      throw error;
    }));
    const labels = got.success ? got.data.labels : null;
    if (!got.success || !internalName || !isMatrixTerminal(labels)
      || labels?.[HERDR_LABEL.workspace] !== sessionName || labels[HERDR_LABEL.tab] !== internalName) {
      this.dropStream(address);
      throw new TerminalRuntimeError("not_found");
    }
    return got.data;
  }

  async openAttachment(sessionName: string, input: {
    paneId: string;
    internalName?: string;
    size: { cols: number; rows: number };
    onData: (data: Uint8Array) => void;
    onExit: (exitCode: number | null) => void;
  }): Promise<ZellijAttachment> {
    const { address } = await this.ownTerminal(sessionName, input.paneId, input.internalName);
    const verifiedOn = this.current;
    const lease = await this.leaseStream();
    let closedByUs = false;
    let reportedFolder: { cwd: string; at: number } | undefined;
    const observeFolder = createOscCwdReader(hostname(), (cwd) => { reportedFolder = { cwd, at: Date.now() }; });
    let stream: HcStream;
    try {
      stream = await lease.connection.attach({
        terminal: address, cols: input.size.cols, rows: input.size.rows, history: ATTACH_HISTORY_LINES,
      }, {
        // Credit goes back only once the runtime has taken the bytes (flow control).
        // A failing consumer must not tear down the shared core connection, which
        // carries every other terminal: its error is logged and the credit returned.
        onData: (chunk, consumed) => {
          try {
            if (!closedByUs) observeFolder(chunk);
            input.onData(chunk);
          } catch (error: unknown) {
            console.error("[terminal-runtime] terminal output consumer failed:", error instanceof Error ? error.name : "UnknownError");
          } finally {
            consumed();
          }
        },
        onClose: () => {
          lease.release();
          if (this.streams.get(address)?.stream === stream) this.streams.delete(address);
          if (closedByUs) return;
          // A finished program is reported once, with its exit code, by the workspace
          // observer. `onExit` here means only that the connection to a terminal
          // still running was lost, which the runtime treats as a disconnect.
          void this.hasFinished(address).then((finished) => { if (!finished) input.onExit(null); }, (error: unknown) => {
            console.warn("[terminal-runtime] herdr-core exit lookup failed:", error instanceof Error ? error.name : "UnknownError");
            input.onExit(null);
          });
        },
      });
    } catch (error: unknown) {
      lease.release();
      if (notFound(error)) throw new TerminalRuntimeError("not_found");
      if (error instanceof TerminalRuntimeError) throw error;
      console.warn("[terminal-runtime] herdr-core attach failed:", error instanceof Error ? error.name : "UnknownError");
      throw new TerminalRuntimeError("unavailable");
    }
    const close = () => {
      closedByUs = true;
      if (this.streams.get(address)?.stream === stream) this.streams.delete(address);
      stream.close();
      lease.release();
    };
    this.streams.set(address, {
      stream,
      binding: `${sessionName} ${input.internalName}`,
      verifiedOn,
      currentCwd: (at) => reportedFolder && at - reportedFolder.at <= OSC_CWD_FRESH_MS ? reportedFolder.cwd : undefined,
      invalidate: () => { if (!closedByUs) { close(); input.onExit(null); } },
    });
    return {
      write: async (data) => { stream.write(Buffer.from(data)); },
      resize: async (cols, rows) => { stream.resize(cols, rows); },
      close: async () => close(),
    };
  }

  private async hasFinished(address: string): Promise<boolean> {
    const terminal = TerminalSchema.safeParse(await this.call("terminal.get", { terminal: address }));
    return terminal.success && isFinished(terminal.data);
  }

  async writeToPane(sessionName: string, paneId: string, data: Uint8Array, internalName?: string): Promise<void> {
    const address = requireAddress(paneId);
    const open = this.streams.get(address);
    // A stream is reused only for the tab it was opened for, and only while the core connection that
    // checked its labels is still the current one; otherwise it is closed and the labels are checked again.
    if (open?.binding === `${sessionName} ${internalName}` && open.verifiedOn !== null && open.verifiedOn === this.current) {
      open.stream.write(Buffer.from(data));
      return;
    }
    if (open) this.dropStream(address);
    // No viewer: attach at the terminal's own size so input never resizes it.
    const terminal = await this.ownTerminal(sessionName, paneId, internalName);
    const lease = await this.leaseStream();
    try {
      const stream = await lease.connection.attach({
        terminal: address, cols: terminal.cols || 80, rows: terminal.rows || 24, history: 0,
      }, { onData: (_chunk, consumed) => consumed(), onClose: () => undefined });
      stream.write(Buffer.from(data));
      stream.close();
    } finally {
      lease.release();
    }
  }

  async dumpPaneText(sessionName: string, paneId: string, full: boolean, internalName?: string): Promise<string> {
    const { address } = await this.ownTerminal(sessionName, paneId, internalName);
    return ReadSchema.parse(await this.call("terminal.read", { terminal: address, lines: full ? READ_FULL_LINES : 0 })).text;
  }

  /**
   * Status facts of the live Matrix terminals in these herdr workspaces (spec
   * 2772 E3): what agents report through OSC 7501 and hooks, with no status
   * files or sweeps. Tabs are uncapped (E4), so the read is one list per
   * workspace, never one list of every terminal. A failed call fails the read,
   * so the status index keeps its last facts.
   */
  async statuses(sessionNames: readonly string[]): Promise<ReadonlyMap<string, HerdrStatusFact>> {
    const facts = new Map<string, HerdrStatusFact>();
    const names = [...new Set(sessionNames)].filter(isHerdrSessionName);
    for (let start = 0; start < names.length; start += STATUS_READ_CONCURRENCY) {
      const groups = await Promise.all(names.slice(start, start + STATUS_READ_CONCURRENCY)
        .map((sessionName) => this.listWorkspace(sessionName)));
      for (const terminal of groups.flat()) {
        const paneId = herdrPaneId(terminal.address);
        if (!paneId || !terminal.status || isFinished(terminal)) continue;
        facts.set(paneId, {
          status: terminal.status.state,
          ...(terminal.status.msg ? { message: terminal.status.msg } : {}),
          // Only its consumer (D58, behind the same switch) reads `turn`. Gateways that load a
          // built runtime package parse entries strictly and would drop every status on it.
          ...(terminal.turn !== undefined && process.env.MATRIX_TERMINAL_UNTIMED_STATUS === "1" ? { turn: terminal.turn } : {}),
          // D58: an untimed fact keeps an unknown time. Until its consumers are qualified this
          // is behind MATRIX_TERMINAL_UNTIMED_STATUS=1; off keeps the previous read-time fallback.
          reportedAt: terminal.status_ms != null
            ? new Date(terminal.status_ms).toISOString()
            : process.env.MATRIX_TERMINAL_UNTIMED_STATUS === "1" ? null : new Date().toISOString(),
        });
      }
    }
    return facts;
  }

  /**
   * Herdr-style agent facts of the live Matrix terminals in these workspaces
   * (spec 2772 agent-status S1): the 7501 report and records, the program in
   * front (argv is reduced to the agent it names and dropped), turn, seen turn
   * and the parent's pane id when it is a Matrix terminal here. Missing core
   * times stay null (D58). One list per workspace, as `statuses`.
   */
  async agentFacts(sessionNames: readonly string[]): Promise<ReadonlyMap<string, HerdrAgentFact>> {
    const facts = new Map<string, HerdrAgentFact>();
    const names = [...new Set(sessionNames)].filter(isHerdrSessionName);
    const observedAtMs = Date.now();
    // The limit watch forgets terminals it is not shown, so it sees every workspace at once.
    const limitCandidates: AgentLimitCandidate[] = [];
    const limitWires = new Map<string, TerminalAgentWireFacts>();
    for (let start = 0; start < names.length; start += STATUS_READ_CONCURRENCY) {
      const groups = await Promise.all(names.slice(start, start + STATUS_READ_CONCURRENCY)
        .map(async (sessionName) => rawMatrixTerminals(await this.call("terminal.list", {
          all: false,
          labels: { [HERDR_LABEL.owner]: MATRIX_OWNER_VALUE, [HERDR_LABEL.workspace]: sessionName },
        }))));
      const candidates: ScreenFallbackCandidate[] = [];
      const byAddress = new Map<string, TerminalAgentWireFacts>();
      for (const { terminal, raw } of groups.flat()) {
        const paneId = herdrPaneId(terminal.address);
        if (!paneId || isFinished(terminal)) continue;
        const record = raw as { parent?: unknown; reported?: unknown; title?: unknown };
        const parent = typeof record.parent === "string" ? record.parent : undefined;
        const parentPaneId = parent && !parent.includes("/") ? herdrPaneId(parent) : undefined;
        const wire = agentWireFactsFromHc(raw, { observedAtMs });
        const session = terminal.labels?.[HERDR_LABEL.workspace];
        const internalName = terminal.labels?.[HERDR_LABEL.tab];
        const binding = session && internalName ? { session, internalName, location: herdrTerminalLocationFromLabels(terminal.labels) } : undefined;
        const attachment = this.streams.get(terminal.address);
        const reported = attachment?.verifiedOn === this.current && attachment?.binding === `${session} ${internalName}`
          ? attachment.currentCwd(observedAtMs)
          : undefined;
        // Herdr resolves the fallback against its foreground process on the terminal host.
        // Preserve the path exactly; the wire display facts may collapse whitespace.
        const path = reported ?? terminal.foreground?.cwd;
        const directory = session && internalName && path ? { session, internalName, path } : undefined;
        facts.set(paneId, { facts: wire, ...(parentPaneId ? { parentPaneId } : {}), ...(directory ? { directory } : {}), ...(binding ? { binding } : {}) });
        byAddress.set(terminal.address, wire);
        candidates.push({
          address: terminal.address,
          agent: wire.foreground?.agent ?? null,
          title: typeof record.title === "string" ? record.title : "",
          reported: record.reported === true,
        });
        // A command launch runs under the exit recorder's `sh`, so the agent's own report may be all that names it.
        limitCandidates.push({
          address: terminal.address,
          agent: wire.foreground?.agent ?? identifyAgent(wire.report?.app),
          working: wire.report?.state === "working",
        });
        limitWires.set(terminal.address, wire);
      }
      // S4: Herdr's screen manifests only for agents that never reported 7501, bounded reads.
      if (screenDetectionEnabled() && candidates.length > 0) {
        const verdicts = await this.screenFallback.detect(candidates);
        for (const [address, verdict] of verdicts) {
          const wire = byAddress.get(address);
          if (wire) wire.screen = { agent: verdict.agent, state: verdict.state, ruleId: verdict.ruleId, priority: verdict.priority, visibleBlocker: verdict.visibleBlocker };
        }
      }
    }
    // Limit producer: an account-limit message as a stopped agent's last words (same switch).
    if (screenDetectionEnabled()) {
      for (const [address, episode] of await this.limitWatch.observe(limitCandidates)) {
        const wire = limitWires.get(address);
        if (wire) {
          wire.limit = {
            agent: episode.agent, window: episode.window, resetsAt: episode.resetsAt,
            line: episode.line, episodeId: episode.episodeId, observedAtMs: episode.observedAtMs,
          };
        }
      }
    }
    return facts;
  }

  /**
   * The visible screen only, never history. The S4 fallback and the limit watch read the
   * same terminal in one pass; a one-second cache (at most 256 screens) makes that one read.
   */
  private readonly recentScreens = new Map<string, { at: number; text: Promise<string> }>();
  private readScreen(address: string): Promise<string> {
    const now = Date.now();
    const cached = this.recentScreens.get(address);
    if (cached && now - cached.at < SCREEN_CACHE_MS) return cached.text;
    for (const [key, entry] of this.recentScreens) if (now - entry.at >= SCREEN_CACHE_MS) this.recentScreens.delete(key);
    if (this.recentScreens.size >= SCREEN_CACHE_MAX) this.recentScreens.delete(this.recentScreens.keys().next().value!);
    const entry = { at: now, text: Promise.resolve("") };
    entry.text = (async () => {
      try {
        return ReadSchema.parse(await this.call("terminal.read", { terminal: address, lines: 0 })).text;
      } catch (error: unknown) {
        // A failed read is not cached: the next caller asks again. Each caller handles the error.
        if (this.recentScreens.get(address) === entry) this.recentScreens.delete(address);
        throw error;
      }
    })();
    this.recentScreens.set(address, entry);
    return entry.text;
  }

  /** Screen reads for the S4 fallback. */
  private readonly screenFallback = createAgentScreenFallback({ read: (address) => this.readScreen(address) });

  /** Limit-screen reads, bounded per terminal and per pass. */
  private readonly limitWatch = createAgentLimitWatch({ read: (address) => this.readScreen(address) });

  /** Each viewer sets its own size on attach; there is no session-wide grid. */
  async resizeSession(): Promise<void> {}

  async subscribeWorkspace(sessionName: string, input: {
    paneIds: string[];
    onEvent: (event: ZellijObserverEvent) => void;
  }): Promise<ZellijObserver> {
    const watched = new Set(input.paneIds);
    return followWorkspaceExits({
      open: () => this.openSocket(this.options.socketPath),
      labels: { [HERDR_LABEL.owner]: MATRIX_OWNER_VALUE, [HERDR_LABEL.workspace]: sessionName },
      timeoutMs: this.timeoutMs,
      onFinished: (address, exitCode) => {
        const paneId = herdrPaneId(address);
        if (paneId && watched.has(paneId)) input.onEvent({ type: "pane-closed", paneId, exitCode });
      },
    });
  }

  close(): void {
    for (const { stream } of this.streams.values()) stream.close();
    this.streams.clear();
    this.attachPool.close();
    this.current?.close();
    this.current = null;
  }
}

/**
 * Follows `events.subscribe` on its own plain-mode connection and reports each
 * finished Matrix terminal once, including those already finished in the
 * snapshot. Idle terminals send nothing; only the core's heartbeat arrives.
 */
export function followWorkspaceExits(options: {
  open(): HcSocket;
  labels: Record<string, string>;
  timeoutMs: number;
  /** `exitCode` is the program's own; null when a signal ended it. */
  onFinished(address: string, exitCode: number | null): void;
}): Promise<ZellijObserver> {
  return new Promise<ZellijObserver>((resolve, reject) => {
    const socket = options.open();
    const decoder = new StringDecoder("utf8");
    let buffered = "";
    let stage: "hello" | "subscribe" | "events" = "hello";
    let closed = false;
    const reported = new Set<string>();
    const observer: ZellijObserver & { closed: boolean } = {
      get closed() { return closed; },
      async close() { finish(); },
    };
    const finish = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      socket.destroy();
    };
    const fail = (error: Error) => {
      const opening = stage !== "events";
      finish();
      if (opening) reject(error);
    };
    const timer = setTimeout(() => fail(new TerminalRuntimeError("unavailable")), options.timeoutMs);
    const finished = (address: string, exitCode: unknown) => {
      if (reported.has(address)) return;
      if (reported.size >= MAX_REPORTED_EXITS) reported.clear();
      reported.add(address);
      options.onFinished(address, typeof exitCode === "number" && Number.isInteger(exitCode) ? exitCode : null);
    };
    const onLine = (line: string) => {
      const message = JSON.parse(line) as { id?: number; result?: unknown; method?: string; params?: unknown };
      if (stage === "hello") {
        stage = "subscribe";
        socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "events.subscribe", params: { labels: options.labels } })}\n`);
        return;
      }
      if (stage === "subscribe") {
        const snapshot = ListSchema.safeParse(message.result);
        if (!snapshot.success) throw new TerminalRuntimeError("unavailable");
        stage = "events";
        clearTimeout(timer);
        resolve(observer);
        for (const terminal of terminals({ terminals: snapshot.data.terminals })) {
          if (isFinished(terminal)) finished(terminal.address, terminal.exit_code);
        }
        return;
      }
      if (message.method === "missed") { finish(); return; }
      if (message.method !== "event") return;
      const event = EventSchema.safeParse(message.params);
      if (event.success && event.data.type === "finished") finished(event.data.terminal, event.data.data.exit_code);
    };
    socket.on("data", (chunk) => {
      if (closed) return;
      try {
        buffered += decoder.write(chunk);
        let newline = buffered.indexOf("\n");
        while (newline >= 0 && !closed) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          if (line.trim()) onLine(line);
          newline = buffered.indexOf("\n");
        }
        if (buffered.length > MAX_EVENT_LINE_BYTES) throw new TerminalRuntimeError("unavailable");
      } catch (error: unknown) {
        console.warn("[terminal-runtime] herdr-core events failed:", error instanceof Error ? error.name : "UnknownError");
        fail(error instanceof Error ? error : new TerminalRuntimeError("unavailable"));
      }
    });
    socket.on("error", (error) => fail(error));
    socket.on("close", () => fail(new TerminalRuntimeError("unavailable")));
    socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: {} })}\n`);
  });
}
