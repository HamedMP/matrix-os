import type { NativeTabAdmission, NativeTabCompletion, NativeTabReservation } from "./native-host-lifecycle.js";
import { randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import {
  TerminalRefSchema,
  TerminalTabClientFrameSchema,
  TerminalTabServerFrameSchema,
  TerminalTabSchema,
  TerminalWorkspaceSchema,
  type TerminalEndedTabRestart,
  type TerminalPaneAction,
  type TerminalTab,
  type TerminalTabUiStatePatch,
  type TerminalWorkspace,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import { TerminalEngineStatusSchema, type TerminalEngineStatus } from "@matrix-os/contracts/terminal-engine";
import { HerdrImportListSchema, type HerdrImportSession } from "@matrix-os/contracts/terminal-agent-status";
import { TerminalDirectoryEntrySchema, TerminalSearchResultSchema, type TerminalDirectoryEntry, type TerminalSearchResult } from "@matrix-os/contracts/terminal-search";
import type { TerminalSearchRequest } from "./terminal-search.js";
import { TERMINAL_DIRECTORY_MAX_ENTRIES } from "./terminal-directory.js";
import { TerminalRuntimeError, terminalRuntimeErrorFromDetails } from "./errors.js";
import { TerminalCommandStateRefSchema, TerminalCommandStateSchema, type TerminalCommandState } from "./terminal-command-state.js";
import { TerminalCommandResultRefSchema, TerminalCommandResultSchema, type TerminalCommandResult } from './terminal-command-state.js';
import { TerminalEndedTabArchiveRequestSchema, type TerminalEndedTabArchiveInput } from "./terminal-ended-tab-archive.js";
import { encodeSocketFrame, SocketFrameDecoder } from "./socket-framing.js";
import {
  TERMINAL_AGENT_STATUS_MAX_ENTRIES, TerminalAgentFactsEntrySchema, TerminalAgentStatusEntrySchema,
  type TerminalAgentFactsEntry, type TerminalAgentFactsOptions, type TerminalAgentStatusEntry,
} from "./agent-status.js";
import {
  MAX_TERMINAL_RUNTIME_RESPONSE_FRAME_BYTES,
  TERMINAL_RUNTIME_CLIENT_REQUEST_TIMEOUT_MS,
} from "./limits.js";
import {
  TerminalRuntimeResponseSchema,
  type TerminalRuntimeRequest,
} from "./socket-protocol.js";
import {
  TerminalScreenCaptureRequestSchema,
  TerminalScreenCaptureSchema,
  type TerminalScreenCapture,
} from "./screen-capture.js";

export interface TerminalRuntimeSocketClientOptions {
  socketPath: string;
  timeoutMs?: number;
}

export interface TerminalRuntimeSocketStream {
  send(frame: z.input<typeof TerminalTabClientFrameSchema>): void;
  close(): void;
}

export class TerminalRuntimeSocketClient {
  private readonly socketPath: string;
  private readonly timeoutMs: number;

  constructor(options: TerminalRuntimeSocketClientOptions) {
    this.socketPath = options.socketPath;
    this.timeoutMs = options.timeoutMs ?? TERMINAL_RUNTIME_CLIENT_REQUEST_TIMEOUT_MS;
  }

  /**
   * Main and project workspaces. Adopted Herdr spaces (scope `herdr`, spec 2772 herdr-import)
   * only with `includeHerdr`: a caller that projects workspaces to a client includes them only
   * when that client asked (`scopes=herdr`); ref checks include them so adopted tabs stay
   * ordinary TerminalRefs.
   */
  async listWorkspaces({ timeoutMs, includeHerdr = false }: { timeoutMs?: number; includeHerdr?: boolean } = {}): Promise<TerminalWorkspace[]> {
    let raw: unknown;
    if (includeHerdr) {
      try {
        raw = await this.call("ListWorkspaces", { includeHerdr: true }, timeoutMs);
      } catch (error: unknown) {
        // A runtime from before Herdr import (mixed versions during a rolling update) refuses the
        // input as invalid. It has no adopted spaces, so the plain list is the whole answer.
        if (!(error instanceof TerminalRuntimeError) || error.code !== "invalid_request") throw error;
        raw = await this.call("ListWorkspaces", {}, timeoutMs);
      }
    } else {
      raw = await this.call("ListWorkspaces", {}, timeoutMs);
    }
    const workspaces = z.array(TerminalWorkspaceSchema).max(1_000).parse(raw);
    return includeHerdr ? workspaces : workspaces.filter((workspace) => workspace.scope !== "herdr");
  }

  /** Null from a runtime that predates herdr-core (spec 2772 A1). */
  async engineStatus(): Promise<TerminalEngineStatus | null> {
    return TerminalEngineStatusSchema.nullable().parse(await this.call("EngineStatus", {}));
  }

  async requestMigration(): Promise<boolean> {
    return this.engineMigration("request");
  }

  async engineMigration(action: "request" | "migrate" | "rollback"): Promise<boolean> {
    return z.boolean().parse(await this.call("EngineMigration", { action }));
  }

  async directory(): Promise<TerminalDirectoryEntry[]> {
    return z.array(TerminalDirectoryEntrySchema).max(TERMINAL_DIRECTORY_MAX_ENTRIES).parse(await this.call("Directory", {}));
  }

  /** Null from a runtime without search. */
  async search(input: TerminalSearchRequest): Promise<TerminalSearchResult | null> {
    return TerminalSearchResultSchema.nullable().parse(await this.call("Search", input));
  }

  async listAgentStatuses(): Promise<TerminalAgentStatusEntry[]> {
    const parsed = z.array(TerminalAgentStatusEntrySchema).max(TERMINAL_AGENT_STATUS_MAX_ENTRIES).parse(await this.call("ListAgentStatuses", {}));
    return parsed.map((entry) => ({
      ...entry,
      ref: TerminalRefSchema.parse(entry.ref),
    }));
  }

  /** Adopts a Herdr space minus `exclude` (spec 2772 herdr-import 3c); null when the import is off. */
  async adoptHerdrTerminals(input: { session: string; spaceId: string; exclude: string[] }): Promise<{
    workspace: TerminalWorkspace; tabs: TerminalTab[]; skipped: Array<{ address: string; reason: "excluded" | "adopted" }>;
  } | null> {
    return z.object({
      workspace: TerminalWorkspaceSchema,
      tabs: z.array(TerminalTabSchema).max(256),
      skipped: z.array(z.object({ address: z.string().max(16), reason: z.enum(["excluded", "adopted"]) }).strict()).max(512),
    }).strict().nullable().parse(await this.call("AdoptHerdrTerminals", input));
  }

  /** Removes Matrix's labels and tab records; the programs keep running in Herdr. Null when the import is off. */
  async unadoptHerdrTerminals(input: { workspaceId: string; tabIds?: string[] }): Promise<{ released: string[]; failed: string[] } | null> {
    return z.object({ released: z.array(z.string()).max(256), failed: z.array(z.string()).max(256) }).strict()
      .nullable().parse(await this.call("UnadoptHerdrTerminals", input));
  }

  /** The owner's own Herdr sessions, read only (spec 2772 herdr-import); null when the runtime has the import off. */
  async listHerdrImport(): Promise<HerdrImportSession[] | null> {
    return HerdrImportListSchema.nullable().parse(await this.call("ListHerdrImport", {}));
  }

  /** Herdr-style agent facts per live tab (spec 2772 agent-status S1); a runtime that predates them answers an error. */
  async listAgentFacts({ includeCwd = false, includeSidebar = false }: TerminalAgentFactsOptions = {}): Promise<TerminalAgentFactsEntry[]> {
    let raw: unknown;
    const cwd = includeCwd ? { includeCwd: true } : {};
    const inputs = [...(includeSidebar ? [{ ...cwd, includeSidebar: true }] : []), ...(includeCwd ? [cwd] : []), {}];
    for (const [index, input] of inputs.entries()) {
      try {
        raw = await this.call("ListAgentFacts", input);
        break;
      } catch (error: unknown) {
        // Older runtimes admit cwd or an empty request, with no verified sidebar facts.
        if (index === inputs.length - 1 || !(error instanceof TerminalRuntimeError) || error.code !== "invalid_request") throw error;
      }
    }
    const parsed = z.array(TerminalAgentFactsEntrySchema).max(TERMINAL_AGENT_STATUS_MAX_ENTRIES).parse(raw);
    return parsed.map((entry) => ({ ...entry, ref: TerminalRefSchema.parse(entry.ref) }));
  }

  /** The live tab a pane belongs to, from zellij's `ZELLIJ_SESSION_NAME` and `ZELLIJ_PANE_ID`. */
  async resolvePane(input: { sessionName: string; paneId: string }): Promise<{ workspaceId: string; tabId: string } | null> {
    return TerminalRefSchema.nullable().parse(await this.call("ResolvePane", input));
  }

  async ensureWorkspace(input: { projectId?: string } = {}): Promise<TerminalWorkspace> {
    return TerminalWorkspaceSchema.parse(await this.call("EnsureWorkspace", input));
  }

  async createTab(workspaceId: string, input: {
    tabId?: string;
    name: string;
    cwd: string;
    accessScope?: TerminalTab["accessScope"];
    nativeHost?: import("@matrix-os/contracts").TerminalNativeHostRef;
    command?: string[];
    agent?: TerminalTab["agent"];
  }): Promise<TerminalTab> {
    return TerminalTabSchema.parse(await this.call("CreateTab", { workspaceId, ...input }));
  }

  async prepareNativeTab(workspaceId: string, input: NativeTabAdmission): Promise<NativeTabReservation> {
    return z.object({ tab: TerminalTabSchema, settlementToken: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(await this.call("PrepareNativeTab", { workspaceId, ...input }));
  }

  async completeNativeTab(ref: { workspaceId: string; tabId: string }, input: NativeTabCompletion): Promise<TerminalTab> {
    return TerminalTabSchema.parse(await this.call("CompleteNativeTab", { ...ref, ...input }));
  }

  async getSnapshot(ref: { workspaceId: string; tabId: string }, expectedIncarnation?: string): Promise<unknown> {
    return this.call("GetSnapshot", { ...ref, ...(expectedIncarnation ? { expectedIncarnation } : {}) });
  }

  async restartEndedTab(ref: { workspaceId: string; tabId: string }, input: TerminalEndedTabRestart): Promise<TerminalTab> {
    try {
      return TerminalTabSchema.parse(await this.call("RestartEndedTab", { ...ref, ...input }));
    } catch (error: unknown) {
      if (error instanceof TerminalRuntimeError && error.code === "invalid_request") throw new TerminalRuntimeError("unavailable");
      throw error;
    }
  }

  /** The tab's screen read from zellij now, or null when the runtime cannot capture it. */
  async captureScreen(ref: { workspaceId: string; tabId: string }, lines: number): Promise<TerminalScreenCapture | null> {
    const input = TerminalScreenCaptureRequestSchema.parse({ workspaceId: ref.workspaceId, tabId: ref.tabId, lines });
    return TerminalScreenCaptureSchema.nullable().parse(await this.call("CaptureScreen", input));
  }

  async getCommandState(ref: { workspaceId: string; tabId: string }, expectedIncarnation?: string): Promise<TerminalCommandState> {
    const input = TerminalCommandStateRefSchema.parse({ ...ref, expectedIncarnation });
    return TerminalCommandStateSchema.parse(await this.call("GetCommandState", input));
  }

  async getCommandResult(ref: { workspaceId: string; tabId: string }, expectedIncarnation: string): Promise<TerminalCommandResult> {
    const input = TerminalCommandResultRefSchema.parse({ ...ref, expectedIncarnation });
    return TerminalCommandResultSchema.parse(await this.call('GetCommandResult', input));
  }

  async archiveEndedTab(ref: { workspaceId: string; tabId: string }, input: TerminalEndedTabArchiveInput): Promise<TerminalTab> {
    return TerminalTabSchema.parse(await this.call("ArchiveEndedTab", TerminalEndedTabArchiveRequestSchema.parse({ ...ref, ...input })));
  }

  async renameTab(ref: { workspaceId: string; tabId: string }, input: { name: string; baseRevision: number }): Promise<TerminalTab> {
    return TerminalTabSchema.parse(await this.call("RenameTab", { ...ref, ...input }));
  }

  async reorderTabs(workspaceId: string, input: { tabIds: string[]; baseRevision: number }): Promise<TerminalWorkspace> {
    return TerminalWorkspaceSchema.parse(await this.call("ReorderTabs", { workspaceId, ...input }));
  }

  async terminateTab(ref: { workspaceId: string; tabId: string }, expectedIncarnation?: string): Promise<void> {
    await this.call("TerminateTab", { ...ref, ...(expectedIncarnation ? { expectedIncarnation } : {}) });
  }

  async deleteTab(ref: { workspaceId: string; tabId: string }, expectedIncarnation?: string): Promise<void> {
    await this.call("DeleteTab", { ...ref, ...(expectedIncarnation !== undefined ? { expectedIncarnation } : {}) });
  }

  async paneAction(ref: { workspaceId: string; tabId: string }, action: TerminalPaneAction): Promise<void> {
    await this.call("PaneAction", { ...ref, action });
  }

  async writeInput(ref: { workspaceId: string; tabId: string }, data: string, expectedIncarnation?: string): Promise<void> {
    await this.call("WriteInput", { ...ref, data, ...(expectedIncarnation ? { expectedIncarnation } : {}) });
  }

  async updateTabUiState(ref: { workspaceId: string; tabId: string }, input: TerminalTabUiStatePatch): Promise<TerminalTab> {
    return TerminalTabSchema.parse(await this.call("UpdateTabUiState", { ...ref, ...input }));
  }

  async resize(ref: { workspaceId: string; tabId: string }, input: {
    mode: "hard" | "soft";
    size: { cols: number; rows: number };
  }): Promise<TerminalWorkspace> {
    return TerminalWorkspaceSchema.parse(await this.call("Resize", { ...ref, ...input }));
  }

  async deletionImpact(workspaceId: string): Promise<{ runningTabs: number; tabs: TerminalTab[] }> {
    return z.object({ runningTabs: z.number().int().min(0), tabs: z.array(TerminalTabSchema).max(10_000) }).parse(
      await this.call("DeletionImpact", { workspaceId }),
    );
  }

  async deleteWorkspace(workspaceId: string, input: { confirmTerminate: boolean }): Promise<void> {
    await this.call("DeleteWorkspace", { workspaceId, ...input });
  }

  attach(input: {
    ref: { workspaceId: string; tabId: string };
    expectedIncarnation?: string;
    viewerId: string;
    fromSeq?: number;
    mode: "hard" | "soft";
    size: { cols: number; rows: number };
    onFrame(frame: z.infer<typeof TerminalTabServerFrameSchema>): void;
    onClose(): void;
    onError(error: Error): void;
  }): TerminalRuntimeSocketStream {
    const requestId = `req_${randomBytes(16).toString("hex")}`;
    const socket = createConnection(this.socketPath);
    const decoder = new SocketFrameDecoder(MAX_TERMINAL_RUNTIME_RESPONSE_FRAME_BYTES);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      socket.end();
    };
    // Queue the handshake first: callers may send frames before connect fires.
    socket.write(encodeSocketFrame({
      version: 1,
      requestId,
      operation: "Attach",
      input: { ...input.ref, viewerId: input.viewerId, fromSeq: input.fromSeq ?? 0, mode: input.mode, size: input.size,
        ...(input.expectedIncarnation ? { expectedIncarnation: input.expectedIncarnation } : {}) },
    }));
    socket.on("data", (chunk) => {
      try {
        for (const raw of decoder.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))) {
          input.onFrame(TerminalTabServerFrameSchema.parse(raw));
        }
      } catch (error) {
        input.onError(error instanceof Error ? error : new Error("Invalid terminal runtime frame"));
        socket.destroy();
      }
    });
    socket.once("error", (error) => input.onError(error));
    socket.once("close", () => { closed = true; input.onClose(); });
    return {
      send: (frame) => {
        if (closed) throw new Error("Terminal runtime stream closed");
        socket.write(encodeSocketFrame(TerminalTabClientFrameSchema.parse(frame)));
      },
      close,
    };
  }

  private call(
    operation: TerminalRuntimeRequest["operation"],
    input: Record<string, unknown>,
    timeoutMs = this.timeoutMs,
  ): Promise<unknown> {
    const requestId = `req_${randomBytes(16).toString("hex")}`;
    const request = { version: 1, requestId, operation, input };
    return new Promise((resolve, reject) => {
      const socket = createConnection(this.socketPath);
      const decoder = new SocketFrameDecoder(MAX_TERMINAL_RUNTIME_RESPONSE_FRAME_BYTES);
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error("Terminal runtime unavailable"));
      }, timeoutMs);
      timer.unref();
      const finish = () => clearTimeout(timer);
      socket.once("connect", () => socket.write(encodeSocketFrame(request)));
      socket.on("data", (chunk) => {
        try {
          const [raw] = decoder.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          if (raw === undefined) return;
          const response = TerminalRuntimeResponseSchema.parse(raw);
          if (!response.ok) throw terminalRuntimeErrorFromDetails(response.error);
          if (response.requestId !== requestId) throw new Error("Terminal runtime response mismatch");
          finish();
          socket.end();
          resolve(response.result);
        } catch (error) {
          finish();
          socket.destroy();
          reject(error);
        }
      });
      socket.once("error", (error) => { finish(); reject(error); });
    });
  }
}
