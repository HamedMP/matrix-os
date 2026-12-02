/**
 * The part of `window.MatrixOS` this app uses. The full contract is
 * packages/contracts/src/app-os in the Matrix OS repository.
 */
export type ErrorCode =
  | "invalid_request" | "undeclared" | "approval_required" | "denied" | "not_found"
  | "conflict" | "busy" | "too_large" | "unavailable";
export type OperationState = "available" | "needs_approval" | "undeclared" | "denied" | "unavailable";
export type CloseReason = "closed" | "ended" | "overflow" | "denied" | "conflict" | "unavailable";
export type TabStatus = "starting" | "running" | "idle" | "exited" | "failed" | "unavailable";

export interface TerminalRef { workspaceId: string; tabId: string }
export interface GridSize { cols: number; rows: number }
export interface Tab { ref: TerminalRef; name: string; status: TabStatus; exitCode?: number | null }
export interface Workspace {
  id: string;
  scope: "main" | "project";
  projectId?: string;
  status: "maintenance" | "starting" | "running" | "degraded" | "stopped";
  tabs: Tab[];
}

export type TerminalFrame =
  | { type: "attached"; canonicalSize: GridSize; nextSeq: number; ownership?: "writer" | "observer" }
  | { type: "snapshot"; canonicalSize: GridSize; seq: number; ansi: string }
  | { type: "output"; seq: number; data: string }
  | { type: "replay-start"; fromSeq: number }
  | { type: "replay-evicted" | "replay-gap"; fromSeq: number; nextSeq: number }
  | { type: "replay-end"; nextSeq: number }
  | { type: "canonical-size"; canonicalSize: GridSize }
  | { type: "lease-revoked" }
  | { type: "exit"; exitCode: number | null }
  | { type: "error"; code: ErrorCode; message: string };
export type SendFrame =
  | { type: "input"; data: string }
  | { type: "binary"; dataBase64: string }
  | { type: "resize"; size: GridSize };

export interface Stream<Frame = never> { send(frame: Frame): void; close(): void }
export interface Handlers<Event> { onEvent?(event: Event): void; onClose?(reason: CloseReason): void }
export interface AttachInput extends GridSize { ref: TerminalRef; mode: "observe" | "control"; fromSeq?: number }

export interface MatrixTerminal {
  tabs: { list(): Promise<{ workspaces: Workspace[] }> };
  /** Names and status only, never output. */
  events(input: Record<string, never>, handlers: Handlers<{ type: string }>): Promise<Stream>;
  tab: { attach(input: AttachInput, handlers: Handlers<TerminalFrame>): Promise<Stream<SendFrame>> };
}
export interface MatrixOs {
  describe(): Promise<{ version: number; operations: { name: string; state: OperationState }[] }>;
}

declare global {
  interface Window {
    /** Both members are absent on an older Matrix and in shared apps. */
    MatrixOS?: { os?: MatrixOs; terminal?: MatrixTerminal };
  }
}
