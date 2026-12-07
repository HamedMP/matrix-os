import { z } from "zod/v4";
import { createCodingOutputBuffer } from "./coding-output-buffer.js";

/**
 * Bounded Agent Client Protocol (ACP) client for `agy acp`: newline-delimited
 * JSON-RPC 2.0 over the child's stdio. Every inbound message is validated
 * before use. Matrix advertises no `fs` or `terminal` capability, so any
 * agent-initiated request other than `session/request_permission` is refused.
 * Permission requests go to an injected policy; this is the seam that Chat
 * approvals plug into.
 */
const MAX_FRAME_BYTES = 1024 * 1024;
const DEFAULT_MAX_PENDING_REQUESTS = 16;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_IGNORED_NOTIFICATIONS = 256;
const MAX_PENDING_PERMISSIONS = 8;
const MAX_RETIRED_IDS = 64;

export type AntigravityAcpErrorKind = "timeout" | "closed" | "remote" | "protocol" | "capacity";
/** Messages are Matrix-authored; agy's own error text is never kept. */
export class AntigravityAcpError extends Error {
  constructor(readonly kind: AntigravityAcpErrorKind, message: string, readonly code?: number) {
    super(message);
    this.name = "AntigravityAcpError";
  }
}

export const AntigravitySessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const JsonRpcIdSchema = z.union([z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), z.string().min(1).max(128)]);
const MethodSchema = z.string().min(1).max(128);
const ResultResponseSchema = z.looseObject({ jsonrpc: z.literal("2.0"), id: JsonRpcIdSchema, result: z.unknown() });
const ErrorResponseSchema = z.looseObject({
  jsonrpc: z.literal("2.0"), id: JsonRpcIdSchema.nullable(),
  error: z.looseObject({ code: z.number().int(), message: z.string().max(4_096).optional() }),
});
const RequestSchema = z.looseObject({ jsonrpc: z.literal("2.0"), id: JsonRpcIdSchema, method: MethodSchema, params: z.unknown().optional() });
const NotificationSchema = z.looseObject({ jsonrpc: z.literal("2.0"), method: MethodSchema, params: z.unknown().optional() });
const SessionUpdateSchema = z.looseObject({
  sessionId: AntigravitySessionIdSchema,
  update: z.looseObject({ sessionUpdate: z.string().min(1).max(64) }),
});
const PermissionOptionKindSchema = z.enum(["allow_once", "allow_always", "reject_once", "reject_always"]);
const PermissionRequestSchema = z.looseObject({
  sessionId: AntigravitySessionIdSchema,
  toolCall: z.looseObject({ toolCallId: z.string().min(1).max(256), kind: z.string().max(64).optional() }),
  options: z.array(z.looseObject({ optionId: z.string().min(1).max(128), kind: PermissionOptionKindSchema })).min(1).max(16),
});

export type AntigravitySessionUpdate = z.infer<typeof SessionUpdateSchema>;
export interface AntigravityPermissionRequest {
  sessionId: string;
  /** agy's id for the tool call; matches the `tool_call` session update. */
  toolCallId: string;
  kind?: string;
  /** agy offered an `allow_once` option, so the action can be allowed one time. */
  allowOnce: boolean;
  /** agy's `rawInput.CommandLine`, only when it is a string within the command-preview bound; owner content, never shown raw. */
  commandLine?: string;
}
/** A policy can grant or refuse one action at a time; standing grants are never selected. */
export type AntigravityPermissionDecision = "allow_once" | "reject_once" | "cancelled";
/** Matches the shared command-preview policy's input bound; longer or non-string input is dropped. */
const MAX_COMMAND_LINE_CHARS = 4_000;
function commandLineOf(rawInput: unknown): string | undefined {
  if (!rawInput || typeof rawInput !== "object" || !Object.hasOwn(rawInput, "CommandLine")) return undefined;
  const value = (rawInput as { CommandLine?: unknown }).CommandLine;
  return typeof value === "string" && value.length <= MAX_COMMAND_LINE_CHARS ? value : undefined;
}
export type AntigravityPermissionPolicy = (request: AntigravityPermissionRequest, signal: AbortSignal) => Promise<AntigravityPermissionDecision>;
/** Refuses every permission request; used when no owner can be asked. */
export const denyAntigravityPermissions: AntigravityPermissionPolicy = async () => "reject_once";

export interface AntigravityAcpClientOptions {
  /** Writes one complete frame to agy's stdin; throws when the pipe is gone. */
  write(line: string): void;
  permissionPolicy: AntigravityPermissionPolicy;
  onUpdate(update: AntigravitySessionUpdate): void;
  /** Called once when the stream can no longer be trusted; the client is closed. */
  onFatal(error: AntigravityAcpError): void;
  maxPendingRequests?: number;
  requestTimeoutMs?: number;
}

interface Pending { resolve(value: unknown): void; reject(error: AntigravityAcpError): void; schema: z.ZodType; timer: ReturnType<typeof setTimeout> }

export function createAntigravityAcpClient(options: AntigravityAcpClientOptions) {
  const maxPending = Math.max(1, Math.min(options.maxPendingRequests ?? DEFAULT_MAX_PENDING_REQUESTS, DEFAULT_MAX_PENDING_REQUESTS));
  const defaultTimeoutMs = Math.max(1, options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
  const buffer = createCodingOutputBuffer(MAX_FRAME_BYTES);
  const pending = new Map<number, Pending>();
  // Responses that arrive after their request timed out are expected, not a protocol break.
  const retired = new Set<number>();
  const permissions = new Map<string | number, AbortController>();
  let nextId = 0;
  let ignored = 0;
  let closed: AntigravityAcpError | undefined;

  function retire(id: number) {
    retired.add(id);
    if (retired.size > MAX_RETIRED_IDS) retired.delete(retired.values().next().value as number);
  }

  function send(message: Record<string, unknown>): boolean {
    if (closed) return false;
    try {
      options.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      return true;
    } catch (error: unknown) {
      console.warn("[antigravity] ACP write failed", error instanceof Error ? error.name : "UnknownError");
      close(new AntigravityAcpError("closed", "Antigravity input closed"));
      return false;
    }
  }

  function close(error = new AntigravityAcpError("closed", "Antigravity closed")) {
    if (closed) return;
    closed = error;
    for (const [id, request] of pending) {
      clearTimeout(request.timer);
      pending.delete(id);
      request.reject(error);
    }
    for (const controller of permissions.values()) controller.abort();
    permissions.clear();
  }

  function fatal(message: string) {
    if (closed) return;
    const error = new AntigravityAcpError("protocol", message);
    close(error);
    options.onFatal(error);
  }

  function respond(id: string | number, body: { result: unknown } | { error: { code: number; message: string } }) {
    send({ id, ...body });
  }

  async function onPermission(id: string | number, params: unknown) {
    const parsed = PermissionRequestSchema.safeParse(params);
    if (!parsed.success) { respond(id, { error: { code: -32602, message: "Invalid params" } }); return; }
    if (permissions.size >= MAX_PENDING_PERMISSIONS || permissions.has(id)) {
      respond(id, { result: { outcome: { outcome: "cancelled" } } });
      return;
    }
    const controller = new AbortController();
    permissions.set(id, controller);
    const { sessionId, toolCall, options: offered } = parsed.data;
    const commandLine = commandLineOf(toolCall.rawInput);
    let decision: AntigravityPermissionDecision;
    try {
      decision = await Promise.race([
        options.permissionPolicy({ sessionId, toolCallId: toolCall.toolCallId, ...(toolCall.kind ? { kind: toolCall.kind } : {}),
          allowOnce: offered.some(option => option.kind === "allow_once"),
          ...(commandLine === undefined ? {} : { commandLine }) }, controller.signal),
        new Promise<"cancelled">(resolve => controller.signal.addEventListener("abort", () => resolve("cancelled"), { once: true })),
      ]);
    } catch (error: unknown) {
      console.warn("[antigravity] Permission policy failed", error instanceof Error ? error.name : "UnknownError");
      decision = "reject_once";
    }
    if (controller.signal.aborted) decision = "cancelled";
    if (permissions.get(id) === controller) permissions.delete(id);
    // Standing options are never selected: allow_always grants too much, and
    // reject_always would silence every later approval card in the session.
    const choice = decision === "cancelled" ? undefined : offered.find(option => option.kind === decision);
    respond(id, { result: { outcome: choice ? { outcome: "selected", optionId: choice.optionId } : { outcome: "cancelled" } } });
  }

  function onFrame(line: string) {
    let value: unknown;
    try { value = JSON.parse(line); } catch (error: unknown) {
      if (error instanceof SyntaxError) { fatal("Antigravity sent invalid JSON"); return; }
      throw error;
    }
    if (value && typeof value === "object" && "method" in value) {
      if ("id" in value) {
        const request = RequestSchema.safeParse(value);
        if (!request.success) { fatal("Antigravity sent an invalid request"); return; }
        if (request.data.method === "session/request_permission") { void onPermission(request.data.id, request.data.params); return; }
        respond(request.data.id, { error: { code: -32601, message: "Method not found" } });
        return;
      }
      const notification = NotificationSchema.safeParse(value);
      if (!notification.success) { fatal("Antigravity sent an invalid notification"); return; }
      const update = notification.data.method === "session/update" ? SessionUpdateSchema.safeParse(notification.data.params) : undefined;
      if (update?.success) { options.onUpdate(update.data); return; }
      if (++ignored > MAX_IGNORED_NOTIFICATIONS) fatal("Antigravity sent too many unknown notifications");
      return;
    }
    const failed = ErrorResponseSchema.safeParse(value);
    const response = failed.success ? failed : ResultResponseSchema.safeParse(value);
    if (!response.success || typeof response.data.id !== "number"
      || (!failed.success && !(value && typeof value === "object" && "result" in value))) {
      fatal("Antigravity sent an invalid response");
      return;
    }
    const request = pending.get(response.data.id);
    if (!request) {
      if (!retired.delete(response.data.id)) fatal("Antigravity answered an unknown request");
      return;
    }
    pending.delete(response.data.id);
    clearTimeout(request.timer);
    if (failed.success) {
      request.reject(new AntigravityAcpError("remote", "Antigravity refused the request", failed.data.error.code));
      return;
    }
    const result = request.schema.safeParse((value as { result: unknown }).result);
    if (result.success) request.resolve(result.data);
    else request.reject(new AntigravityAcpError("protocol", "Antigravity returned an unexpected result"));
  }

  return {
    receive(chunk: Buffer): void {
      if (closed) return;
      try {
        buffer.push(chunk, line => {
          if (closed) return false;
          if (line.trim()) onFrame(line);
        });
      } catch (error: unknown) {
        // This runs inside agy's stdout listener: nothing may escape to the
        // process. Any failure ends this turn only.
        if (error instanceof RangeError) fatal("Antigravity sent an oversized frame");
        else { console.warn("[antigravity] ACP frame handling failed:", error instanceof Error ? error.name : "UnknownError"); fatal("Antigravity frame handling failed"); }
      }
    },
    /** Flushes a final unterminated frame when agy's stdout ends. */
    end(): void {
      if (closed) return;
      try {
        const tail = buffer.finish();
        if (tail.trim()) onFrame(tail);
      } catch (error: unknown) {
        if (error instanceof RangeError) fatal("Antigravity sent an oversized frame");
        else { console.warn("[antigravity] ACP frame handling failed:", error instanceof Error ? error.name : "UnknownError"); fatal("Antigravity frame handling failed"); }
      }
    },
    request<T>(method: string, params: unknown, schema: z.ZodType<T>, requestOptions: { timeoutMs?: number } = {}): Promise<T> {
      if (closed) return Promise.reject(closed);
      if (pending.size >= maxPending) return Promise.reject(new AntigravityAcpError("capacity", "Too many Antigravity requests"));
      const id = ++nextId;
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (!pending.delete(id)) return;
          retire(id);
          reject(new AntigravityAcpError("timeout", "Antigravity did not answer in time"));
        }, Math.max(1, requestOptions.timeoutMs ?? defaultTimeoutMs));
        timer.unref?.();
        pending.set(id, { resolve: resolve as (value: unknown) => void, reject, schema, timer });
        if (!send({ id, method, params })) {
          if (pending.delete(id)) { clearTimeout(timer); reject(closed ?? new AntigravityAcpError("closed", "Antigravity closed")); }
        }
      });
    },
    notify(method: string, params: unknown): void {
      send({ method, params });
    },
    /** Sends `session/cancel` and withdraws every undecided permission request. */
    cancel(sessionId: string): void {
      send({ method: "session/cancel", params: { sessionId } });
      for (const controller of permissions.values()) controller.abort();
    },
    close,
    get pendingCount() { return pending.size; },
    get closedReason() { return closed; },
  };
}

export type AntigravityAcpClient = ReturnType<typeof createAntigravityAcpClient>;
