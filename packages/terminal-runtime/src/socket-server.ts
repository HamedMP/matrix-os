import type { NativeTabAdmission, NativeTabCompletion, NativeTabReservation } from "./native-host-lifecycle.js";
import { createTerminalOutputHandoff } from "./output-handoff.js";
import { chmod, lstat, mkdir, unlink } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import {
  normalizeTerminalSnapshot,
  type TerminalScrollState,
  TerminalTabClientFrameSchema,
  type TerminalPaneAction,
  type TerminalRef,
  type TerminalTabServerFrameSchema,
  type TerminalTab,
  type TerminalTabUiStatePatch,
  type TerminalWorkspace,
} from "@matrix-os/contracts";
import type { z } from "zod/v4";
import { terminalRuntimeErrorDetails } from "./errors.js";
import type { TerminalSnapshot } from "./workspace-store.js";
import { encodeSocketFrame, SocketFrameDecoder } from "./socket-framing.js";
import type { TerminalSizeListener } from "./workspace-resize.js";
import { TerminalFrameQueue } from "./input-frame-queue.js";
import { presentZellijSnapshot } from "./zellij-screen-dump.js";
import { TerminalCommandStateSchema, type TerminalCommandState } from "./terminal-command-state.js";
import { TerminalCommandResultSchema, type TerminalCommandResult } from './terminal-command-state.js';
import type { TerminalEndedTabArchiveInput } from "./terminal-ended-tab-archive.js";
import { TerminalRuntimeError } from "./errors.js";
import {
  MAX_TERMINAL_RUNTIME_RESPONSE_FRAME_BYTES,
  TERMINAL_RUNTIME_SERVER_IDLE_TIMEOUT_MS,
} from "./limits.js";
import {
  TerminalRuntimeRequestSchema,
  type TerminalRuntimeRequest,
  type TerminalRuntimeResponse,
} from "./socket-protocol.js";
import type { TerminalScreenCapture } from "./screen-capture.js";
import type { TerminalEndedTabRestart } from "@matrix-os/contracts";

export interface TerminalRuntimeControlApi {
  prepareNativeTab?(workspaceId: string, input: NativeTabAdmission): Promise<NativeTabReservation>;
  completeNativeTab?(ref: TerminalRef, input: NativeTabCompletion): Promise<TerminalTab>;
  archiveEndedTab?(ref: TerminalRef, input: TerminalEndedTabArchiveInput): Promise<TerminalTab>;
  restartEndedTab?(ref: TerminalRef, input: TerminalEndedTabRestart): Promise<TerminalTab>;
  getCommandState?(ref: TerminalRef, expectedIncarnation?: string): Promise<TerminalCommandState>;
  captureScreen?(input: { workspaceId: string; tabId: string; lines: number }): Promise<TerminalScreenCapture | null>;
  getCommandResult?(ref: TerminalRef, expectedIncarnation: string): Promise<TerminalCommandResult>;
  scrollState?(ref: TerminalRef, line?: number): Promise<TerminalScrollState | null>;
  listWorkspaces(): Promise<TerminalWorkspace[]>;
  ensureWorkspace(input?: { projectId?: string }): Promise<TerminalWorkspace>;
  createTab(workspaceId: string, input: {
    tabId?: string;
    name: string;
    cwd: string;
    accessScope?: TerminalTab["accessScope"];
    nativeHost?: import("@matrix-os/contracts").TerminalNativeHostRef;
    command?: string[];
    agent?: TerminalTab["agent"];
  }): Promise<TerminalTab>;
  getSnapshot(ref: { workspaceId: string; tabId: string }, expectedIncarnation?: string): Promise<TerminalSnapshot | undefined>;
  renameTab(ref: { workspaceId: string; tabId: string }, input: { name: string; baseRevision: number }): Promise<TerminalTab>;
  reorderTabs(workspaceId: string, input: { tabIds: string[]; baseRevision: number }): Promise<TerminalWorkspace>;
  terminateTab(ref: { workspaceId: string; tabId: string }, expectedIncarnation?: string): Promise<void>;
  deleteTab(ref: { workspaceId: string; tabId: string }, expectedIncarnation?: string): Promise<void>;
  paneAction(ref: { workspaceId: string; tabId: string }, action: TerminalPaneAction): Promise<void>;
  writeInput(ref: { workspaceId: string; tabId: string }, data: string, expectedIncarnation?: string): Promise<void>;
  updateTabUiState(ref: { workspaceId: string; tabId: string }, input: TerminalTabUiStatePatch): Promise<TerminalTab>;
  resize(ref: { workspaceId: string; tabId: string }, input: { mode: "hard" | "soft"; size: { cols: number; rows: number } }, viewerId?: string, expectedIncarnation?: string): Promise<TerminalWorkspace>;
  deletionImpact(workspaceId: string): Promise<{ runningTabs: number; tabs: TerminalTab[] }>;
  deleteWorkspace(workspaceId: string, input: { confirmTerminate: boolean }): Promise<void>;
  attach(ref: TerminalRef, input: TerminalSizeListener & {
    viewerId: string;
    expectedIncarnation?: string;
    send(data: Uint8Array): void | Promise<void>;
    onExit(exitCode: number | null): void | Promise<void>;
  }): Promise<{ write(data: string | Uint8Array): Promise<void>; touch(): void; detach(): Promise<void> }>;
}

type TerminalServerFrame = z.infer<typeof TerminalTabServerFrameSchema>;
const LIVE_TAIL_FROM_SEQ = Number.MAX_SAFE_INTEGER;

function encodeSocketResponseFrame(value: unknown): Buffer {
  return encodeSocketFrame(value, MAX_TERMINAL_RUNTIME_RESPONSE_FRAME_BYTES);
}

export interface TerminalRuntimeSocketServerOptions {
  socketPath: string;
  runtime: TerminalRuntimeControlApi;
  /** Per-tab agent status reported from inside panes; absent means none is reported. */
  agentStatus?: {
    list(): Promise<unknown[]>;
    /** Herdr-style agent facts per live tab (spec 2772 agent-status S1). */
    agentFacts?(options?: { includeCwd?: boolean; includeSidebar?: boolean }): Promise<unknown[]>;
    resolvePane?(sessionName: string, paneId: string): Promise<unknown>;
  };
  /** Engine and herdr-core readiness (spec 2772 A1); absent means a Zellij-only runtime. */
  engineStatus?: { status(): Promise<unknown> };
  engineMigration?: (action: "request" | "migrate" | "rollback") => Promise<boolean>;
  /** Every terminal with its address (spec 2772 C1); absent answers an empty list. */
  directory?: { list(): Promise<unknown[]> };
  /** The owner's own Herdr sessions, read only (spec 2772 herdr-import phase 1); absent answers null. */
  herdrImport?: { list(): Promise<unknown[]> };
  /** Herdr import phase 3c; absent answers null. */
  herdrAdoption?: {
    adopt(input: { session: string; spaceId: string; exclude: readonly string[] }): Promise<unknown>;
    unadopt(input: { workspaceId: string; tabIds?: readonly string[] }): Promise<unknown>;
  };
  /** Literal search over terminal text (spec 2772 C2); absent answers null. */
  search?: { search(input: import("./terminal-search.js").TerminalSearchRequest): Promise<unknown> };
  maxConnections?: number;
  idleTimeoutMs?: number;
}

export class TerminalRuntimeSocketServer {
  private readonly options: TerminalRuntimeSocketServerOptions;
  private readonly connections = new Set<Socket>();
  private server: Server | null = null;

  constructor(options: TerminalRuntimeSocketServerOptions) {
    this.options = options;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const socketDirectory = dirname(this.options.socketPath);
    await mkdir(socketDirectory, { recursive: true, mode: 0o700 });
    const directoryEntry = await lstat(socketDirectory);
    if (!directoryEntry.isDirectory() || directoryEntry.isSymbolicLink()) {
      throw new Error("Terminal runtime socket directory is invalid");
    }
    await chmod(socketDirectory, 0o700);
    await removeStaleSocket(this.options.socketPath);
    const server = createServer((socket) => this.accept(socket));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      const previousUmask = process.umask(0o177);
      try {
        server.listen(this.options.socketPath, () => {
          server.off("error", reject);
          resolve();
        });
      } finally {
        process.umask(previousUmask);
      }
    });
    // Defense in depth in case platform-specific socket creation ignores umask.
    await chmod(this.options.socketPath, 0o600);
  }

  async close(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    for (const socket of this.connections) {
      socket.end(encodeSocketResponseFrame({
        version: 1,
        ok: false,
        error: { code: "unavailable", message: "Terminal runtime is restarting" },
      } satisfies TerminalRuntimeResponse));
    }
    this.connections.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await unlink(this.options.socketPath).catch((error: unknown) => {
      if (!isMissing(error)) throw error;
    });
  }

  private accept(socket: Socket): void {
    if (this.connections.size >= (this.options.maxConnections ?? 256)) {
      socket.end(encodeSocketResponseFrame({
        version: 1,
        ok: false,
        error: { code: "unavailable", message: "Terminal runtime is busy" },
      } satisfies TerminalRuntimeResponse));
      return;
    }
    this.connections.add(socket);
    socket.setTimeout(
      this.options.idleTimeoutMs ?? TERMINAL_RUNTIME_SERVER_IDLE_TIMEOUT_MS,
      () => socket.destroy(),
    );
    const decoder = new SocketFrameDecoder();
    let handled = false;
    const inputQueue = new TerminalFrameQueue({
      onOverflow: () => {
        console.warn("[terminal-runtime] input queue full");
        socket.destroy();
      },
      onError: (error) => {
        console.error("[terminal-runtime] stream frame failed", error instanceof Error ? error.name : "unknown_error");
        socket.destroy();
      },
    });
    socket.on("data", (chunk) => {
      try {
        const frames = decoder.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        for (const frame of frames) {
          if (!handled) {
            handled = true;
            void this.handle(socket, frame).then((handler) => {
              if (handler) inputQueue.resume(handler);
            }).catch((error: unknown) => {
              console.error("[terminal-runtime] attach request failed", error);
              socket.end(encodeSocketResponseFrame({
                version: 1,
                ok: false,
                error: { code: "failed", message: "Terminal operation failed" },
              } satisfies TerminalRuntimeResponse));
            });
          } else {
            inputQueue.enqueue(TerminalTabClientFrameSchema.parse(frame));
          }
        }
      } catch (error) {
        console.error(
          "[terminal-runtime] invalid socket frame",
          error instanceof Error ? error.name : "unknown_error",
        );
        handled = true;
        socket.end(encodeSocketResponseFrame({
          version: 1,
          ok: false,
          error: { code: "invalid_request", message: "Invalid terminal runtime request" },
        } satisfies TerminalRuntimeResponse));
      }
    });
    socket.once("close", () => { inputQueue.close(); this.connections.delete(socket); });
    socket.once("error", () => { inputQueue.close(); this.connections.delete(socket); });
  }

  private async handle(socket: Socket, raw: unknown): Promise<((raw: unknown) => Promise<void>) | null> {
    const parsed = TerminalRuntimeRequestSchema.safeParse(raw);
    if (!parsed.success) {
      socket.end(encodeSocketResponseFrame({
        version: 1,
        ok: false,
        error: { code: "invalid_request", message: "Invalid terminal runtime request" },
      } satisfies TerminalRuntimeResponse));
      return null;
    }
    if (parsed.data.operation === "Attach") return this.handleAttach(socket, parsed.data);
    if (parsed.data.operation === "EngineMigration" && parsed.data.input.action !== "request") socket.setTimeout(0);
    try {
      const result = await this.dispatch(parsed.data);
      socket.end(encodeSocketResponseFrame({
        version: 1,
        requestId: parsed.data.requestId,
        ok: true,
        result,
      } satisfies TerminalRuntimeResponse));
      return null;
    } catch (error: unknown) {
      console.error("[terminal-runtime] control request failed", error);
      const details = terminalRuntimeErrorDetails(error);
      socket.end(encodeSocketResponseFrame({
        version: 1,
        requestId: parsed.data.requestId,
        ok: false,
        error: details,
      } satisfies TerminalRuntimeResponse));
      return null;
    }
  }

  private async handleAttach(
    socket: Socket,
    request: Extract<TerminalRuntimeRequest, { operation: "Attach" }>,
  ): Promise<(raw: unknown) => Promise<void>> {
    socket.setTimeout(0);
    const ref = { workspaceId: request.input.workspaceId, tabId: request.input.tabId };
    const resized = request.input.expectedIncarnation
      ? await this.options.runtime.resize(ref, { ...request.input, mode: "soft" }, undefined,
        request.input.expectedIncarnation)
      : await this.options.runtime.resize(ref, { ...request.input, mode: "soft" });
    const tab = resized.tabs.find((candidate) => candidate.id === ref.tabId);
    if (!tab) throw new Error("Terminal tab not found");
    const readSnapshot = () => request.input.expectedIncarnation
      ? this.options.runtime.getSnapshot(ref, request.input.expectedIncarnation)
      : this.options.runtime.getSnapshot(ref);
    const cursorFor = (snapshot: Awaited<ReturnType<typeof readSnapshot>>) => {
      const effectiveFromSeq = request.input.fromSeq === LIVE_TAIL_FROM_SEQ
        ? (snapshot?.seq ?? -1) + 1
        : request.input.fromSeq;
      return {
        effectiveFromSeq,
        nextSeq: Math.max(effectiveFromSeq, (snapshot?.seq ?? -1) + 1),
        revision: Math.max(tab.revision, snapshot?.revision ?? 0),
      };
    };
    const send = (frame: TerminalServerFrame) => {
      if (!socket.destroyed) socket.write(encodeSocketResponseFrame(frame));
    };
    // Open the handshake before native admission so startup input queues at the
    // socket boundary and a slow native attachment cannot stall the client. The
    // cursor here is provisional; replay-end carries the admitted cursor.
    const provisional = cursorFor(await readSnapshot());
    let nextSeq = provisional.nextSeq;
    let revision = provisional.revision;
    send({
      type: "attached",
      terminalRef: ref,
      canonicalSize: resized.canonicalSize,
      revision,
      nextSeq,
      capabilities: this.options.runtime.scrollState ? ["binary-input-v1", "native-scroll-v1"] : ["binary-input-v1"],
    });
    const decoder = new TextDecoder();
    const output = createTerminalOutputHandoff((data) => {
      const text = decoder.decode(data, { stream: true });
      if (text) send({ type: "output", terminalRef: ref, revision, seq: nextSeq++, data: text });
    });
    socket.once("close", () => output.dispose());
    const viewer = await this.options.runtime.attach(ref, {
      viewerId: request.input.viewerId,
      ...(request.input.expectedIncarnation ? { expectedIncarnation: request.input.expectedIncarnation } : {}),
      send: (data) => {
        try { output.write(data); }
        catch (error: unknown) {
          output.dispose();
          socket.destroy();
          throw error;
        }
      },
      onDisconnect: () => { socket.end(); },
      onCanonicalSize: (canonicalSize, workspaceRevision) => {
        send({ type: "canonical-size", terminalRef: ref, revision: workspaceRevision, canonicalSize });
      },
      onExit: (exitCode) => {
        revision += 1;
        send({ type: "exit", terminalRef: ref, revision, exitCode });
        socket.end();
      },
    });
    let detached = false;
    const detach = async () => {
      if (detached) return;
      detached = true;
      await viewer.detach();
    };
    if (socket.destroyed) await detach();
    else socket.once("close", () => { void detach().catch((error: unknown) => {
      console.error("[terminal-runtime] detach failed", error instanceof Error ? error.name : "unknown_error");
    }); });
    // Admit the live viewer before reading its replay baseline. A checkpoint
    // that advances while admission is pending must be included in this
    // handshake. Output received during the read is bounded and released once.
    try {
      const snapshot = await readSnapshot();
      const admitted = cursorFor(snapshot);
      const effectiveFromSeq = admitted.effectiveFromSeq;
      nextSeq = admitted.nextSeq;
      revision = admitted.revision;
      send({ type: "replay-start", terminalRef: ref, revision, fromSeq: effectiveFromSeq });
      if (snapshot) {
        if (effectiveFromSeq < snapshot.seq) {
          send({ type: "replay-evicted", terminalRef: ref, revision, fromSeq: effectiveFromSeq, nextSeq: snapshot.seq });
        }
        send({
          type: "snapshot",
          terminalRef: ref,
          canonicalSize: resized.canonicalSize,
          revision,
          presentationRevision: snapshot.presentationRevision,
          seq: snapshot.seq,
          ansi: normalizeTerminalSnapshot(presentZellijSnapshot(snapshot.ansi, snapshot.viewport.length, resized.canonicalSize.rows)),
          viewport: { top: 0, rows: Math.min(snapshot.viewport.length || resized.canonicalSize.rows, 200) },
        });
      }
      send({ type: "replay-end", terminalRef: ref, revision, nextSeq, toSeq: snapshot?.seq ?? null });
      output.flush();
    } catch (error: unknown) {
      output.dispose();
      await detach();
      throw error;
    }
    if (!socket.destroyed && request.input.mode === "hard") {
      await this.options.runtime.resize(ref, request.input, request.input.viewerId);
    }
    let scrollQueryPending = false;
    return async (raw) => {
      const frame = TerminalTabClientFrameSchema.parse(raw);
      if (frame.terminalRef.workspaceId !== ref.workspaceId || frame.terminalRef.tabId !== ref.tabId) {
        throw new Error("Terminal reference mismatch");
      }
      if (frame.type === "scroll-query") {
        if (scrollQueryPending) return;
        scrollQueryPending = true;
        // Read-only plugin startup must never hold typing or heartbeat frames.
        void (async () => {
          try {
            const state = await this.options.runtime.scrollState?.(ref) ?? null;
            if (!detached) send({ type: "scroll-state", terminalRef: ref, revision, state });
          } catch (error: unknown) {
            console.warn("[terminal-runtime] native scroll query failed", error instanceof Error ? error.name : "unknown_error");
            if (!detached) send({ type: "scroll-state", terminalRef: ref, revision, state: null });
          } finally { scrollQueryPending = false; }
        })();
        return;
      }
      if (frame.type === "scroll-to") {
        const state = await this.options.runtime.scrollState?.(ref, frame.line) ?? null;
        send({ type: "scroll-state", terminalRef: ref, revision, state });
      }
      if (frame.type === "input") await viewer.write(frame.data);
      if (frame.type === "binary") await viewer.write(Buffer.from(frame.dataBase64, "base64"));
      if (frame.type === "resize") {
        const workspace = await this.options.runtime.resize(ref, frame, request.input.viewerId);
        revision = workspace.revision;
        send({ type: "canonical-size", terminalRef: ref, revision, canonicalSize: workspace.canonicalSize });
      }
      if (frame.type === "detach") {
        await detach();
        socket.end();
      }
      if (frame.type === "ping") viewer.touch();
      if (frame.type === "ping") {
        send({ type: "pong", terminalRef: ref, revision });
      }
    };
  }

  private async dispatch(request: TerminalRuntimeRequest): Promise<unknown> {
    switch (request.operation) {
      case "PrepareNativeTab": {
        if (!this.options.runtime.prepareNativeTab) throw new TerminalRuntimeError("unavailable");
        return this.options.runtime.prepareNativeTab(request.input.workspaceId, request.input);
      }
      case "CompleteNativeTab": {
        if (!this.options.runtime.completeNativeTab) throw new TerminalRuntimeError("unavailable");
        return this.options.runtime.completeNativeTab(request.input, request.input);
      }
      case "ListWorkspaces": {
        const workspaces = await this.options.runtime.listWorkspaces();
        return request.input.includeHerdr ? workspaces : workspaces.filter((workspace) => workspace.scope !== "herdr");
      }
      case "ListAgentStatuses": return this.options.agentStatus?.list() ?? [];
      case "ListAgentFacts": return (await this.options.agentStatus?.agentFacts?.(request.input)) ?? [];
      case "ListHerdrImport": return this.options.herdrImport ? await this.options.herdrImport.list() : null;
      case "AdoptHerdrTerminals": return this.options.herdrAdoption ? await this.options.herdrAdoption.adopt(request.input) : null;
      case "UnadoptHerdrTerminals": return this.options.herdrAdoption ? await this.options.herdrAdoption.unadopt(request.input) : null;
      case "EngineMigration": return (await this.options.engineMigration?.(request.input.action)) ?? false;
      case "EngineStatus": return (await this.options.engineStatus?.status()) ?? null;
      case "Directory": return (await this.options.directory?.list()) ?? [];
      case "Search": return (await this.options.search?.search(request.input)) ?? null;
      case "ResolvePane": return (await this.options.agentStatus?.resolvePane?.(request.input.sessionName, request.input.paneId)) ?? null;
      case "EnsureWorkspace": return this.options.runtime.ensureWorkspace(request.input);
      case "CreateTab": return this.options.runtime.createTab(request.input.workspaceId, request.input);
      case "GetSnapshot": {
        const { expectedIncarnation, ...ref } = request.input;
        return expectedIncarnation ? this.options.runtime.getSnapshot(ref, expectedIncarnation) : this.options.runtime.getSnapshot(ref);
      }
      // An older runtime API without capture answers null; readers then use the snapshot.
      case "CaptureScreen": return (await this.options.runtime.captureScreen?.(request.input)) ?? null;
      case "GetCommandState": {
        const { workspaceId, tabId, expectedIncarnation } = request.input;
        const result = await this.options.runtime.getCommandState?.({ workspaceId, tabId }, expectedIncarnation);
        const state = TerminalCommandStateSchema.safeParse(result);
        return state.success ? state.data : "unknown";
      }
      case 'GetCommandResult': {
        const { workspaceId, tabId, expectedIncarnation } = request.input;
        const result = TerminalCommandResultSchema.safeParse(await this.options.runtime.getCommandResult?.({ workspaceId, tabId }, expectedIncarnation));
        return result.success ? result.data : { state: 'unknown' };
      }
      case "ArchiveEndedTab": {
        if (!this.options.runtime.archiveEndedTab) throw new TerminalRuntimeError("unavailable");
        const { workspaceId, tabId, ...input } = request.input;
        return this.options.runtime.archiveEndedTab({ workspaceId, tabId }, input);
      }
      case "RestartEndedTab": {
        if (!this.options.runtime.restartEndedTab) throw new TerminalRuntimeError("unavailable");
        const { workspaceId, tabId, ...input } = request.input;
        return this.options.runtime.restartEndedTab({ workspaceId, tabId }, input);
      }
      case "RenameTab": return this.options.runtime.renameTab(
        { workspaceId: request.input.workspaceId, tabId: request.input.tabId },
        { name: request.input.name, baseRevision: request.input.baseRevision },
      );
      case "ReorderTabs": return this.options.runtime.reorderTabs(request.input.workspaceId, request.input);
      case "TerminateTab": {
        const ref = { workspaceId: request.input.workspaceId, tabId: request.input.tabId };
        return (request.input.expectedIncarnation
          ? this.options.runtime.terminateTab(ref, request.input.expectedIncarnation)
          : this.options.runtime.terminateTab(ref)).then(() => null);
      }
      case "DeleteTab": {
        const { expectedIncarnation, ...ref } = request.input;
        return (expectedIncarnation
          ? this.options.runtime.deleteTab(ref, expectedIncarnation)
          : this.options.runtime.deleteTab(ref)).then(() => null);
      }
      case "PaneAction": return this.options.runtime.paneAction(
        { workspaceId: request.input.workspaceId, tabId: request.input.tabId },
        request.input.action,
      ).then(() => null);
      case "WriteInput": {
        const ref = { workspaceId: request.input.workspaceId, tabId: request.input.tabId };
        return (request.input.expectedIncarnation
          ? this.options.runtime.writeInput(ref, request.input.data, request.input.expectedIncarnation)
          : this.options.runtime.writeInput(ref, request.input.data)).then(() => null);
      }
      case "UpdateTabUiState": {
        const { workspaceId, tabId, ...input } = request.input;
        return this.options.runtime.updateTabUiState({ workspaceId, tabId }, input);
      }
      case "Resize": return this.options.runtime.resize(
        { workspaceId: request.input.workspaceId, tabId: request.input.tabId },
        { mode: request.input.mode, size: request.input.size },
      );
      case "DeletionImpact": return this.options.runtime.deletionImpact(request.input.workspaceId);
      case "DeleteWorkspace": return this.options.runtime.deleteWorkspace(request.input.workspaceId, request.input).then(() => null);
      case "Attach": throw new Error("Attach must use stream dispatch");
    }
  }
}

async function removeStaleSocket(path: string): Promise<void> {
  try {
    const entry = await lstat(path);
    if (!entry.isSocket()) throw new Error("Terminal runtime socket path is occupied");
    await unlink(path);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
