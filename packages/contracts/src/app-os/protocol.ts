import { z } from "zod/v4";
import { AppIdentitySchema } from "#app-capabilities";
import { APP_OS_RISKY_SCOPE_NAMES, AppOsScopeSchema, type AppOsRiskyScope, type AppOsScope } from "#app-os/scopes";

export const APP_OS_VERSION = 1;
export const APP_OS_CALL_PATH = "/api/app-os/call";
export const APP_OS_SOCKET_PATH = "/ws/app-os";
export const APP_GRANTS_PATH = "/api/app-grants";
/**
 * Reserved name for `POST /api/app-os/call`. It returns an `AppOsDescription`,
 * needs no scope, and is not in the registry, so it is never listed or granted.
 */
export const APP_OS_DESCRIBE_OPERATION = "os.describe";

export const MAX_APP_OS_CALL_REQUEST_BYTES = 256 * 1024;
export const MAX_APP_OS_CALL_REPLY_BYTES = 8 * 1024 * 1024;
export const APP_OS_GATEWAY_TIMEOUT_MS = 30_000;
export const APP_OS_HOST_TIMEOUT_MS = 35_000;
export const APP_OS_CALLS_PER_MINUTE = 600;
export const APP_OS_CALLS_IN_FLIGHT_PER_APP = 16;
export const APP_OS_CALLS_IN_FLIGHT = 64;
export const APP_OS_KERNEL_SUBMITS_PER_MINUTE = 10;
export const APP_OS_STREAMS_PER_DOCUMENT = 8;
/**
 * Events a client holds until the app has its stream: this many, within
 * `MAX_APP_OS_STREAM_BUFFER_BYTES` beside one snapshot. More is an overflow.
 */
export const APP_OS_OPENING_EVENTS = 256;
export const APP_OS_STREAMS = 32;
export const MAX_APP_OS_CLIENT_FRAME_BYTES = 64 * 1024;
/** Room for `type`, `id`, `app` and the operation name around an app's own payload. */
export const APP_OS_ENVELOPE_BYTES = 1024;
/** The published limits of an app's own JSON: a call's input, and a subscription's input or one sent frame. */
export const MAX_APP_OS_CALL_INPUT_BYTES = MAX_APP_OS_CALL_REQUEST_BYTES - APP_OS_ENVELOPE_BYTES;
export const MAX_APP_OS_SEND_BYTES = MAX_APP_OS_CLIENT_FRAME_BYTES - APP_OS_ENVELOPE_BYTES;
export const MAX_APP_OS_STREAM_BUFFER_BYTES = 1024 * 1024;
export const APP_OS_SOCKET_IDLE_MS = 90_000;
export const APP_OS_REAUTHORIZE_MS = 5_000;
export const APP_OS_PROMPT_TIMEOUT_MS = 5 * 60_000;
export const MAX_APP_GRANTS_FILE_BYTES = 64 * 1024;
export const MAX_APP_GRANTS_APPS = 256;

/** UTF-8 bytes of the `data` of one chunk. */
export const MAX_APP_OS_SNAPSHOT_CHUNK_BYTES = 64 * 1024;
/**
 * Chunks in one snapshot: 32 MiB. The terminal limit is 5 Mi characters, and
 * JSON can spend six bytes on one character (ESC becomes `\u001b`).
 */
export const APP_OS_SNAPSHOT_MAX_CHUNKS = 512;
export const MAX_APP_OS_SNAPSHOT_BYTES = APP_OS_SNAPSHOT_MAX_CHUNKS * MAX_APP_OS_SNAPSHOT_CHUNK_BYTES;

/** UTF-8 length without TextEncoder. An unpaired surrogate counts as U+FFFD, three bytes. */
export function appOsUtf8Bytes(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code < 0xdc00 && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      index++;
    } else bytes += 3;
  }
  return bytes;
}

export const APP_OS_ERROR_CODES = [
  "invalid_request", "undeclared", "approval_required", "denied", "not_found", "conflict", "busy", "too_large", "unavailable",
] as const;
export const AppOsErrorCodeSchema = z.enum(APP_OS_ERROR_CODES);
export type AppOsErrorCode = z.infer<typeof AppOsErrorCodeSchema>;
/** The only messages an app sees. Each is unique, so a boundary that keeps only an error's message keeps its code. */
export const APP_OS_ERROR_MESSAGES: Readonly<Record<AppOsErrorCode, string>> = Object.freeze({
  invalid_request: "Invalid request",
  undeclared: "This app does not declare the permission it needs",
  approval_required: "This app needs the owner's approval",
  denied: "Access is not allowed",
  not_found: "Not found",
  conflict: "This changed or is in use elsewhere",
  busy: "Too many requests, try again soon",
  too_large: "Too much data",
  unavailable: "This is unavailable right now",
});
/**
 * Opaque name of one installation of an app. The gateway sends it with
 * `approval_required` and requires it back with the grant, so an approval can
 * only reach the installation the owner was asked about. Hosts keep it; the
 * app-facing client drops it.
 */
export const AppOsInstallationSchema = z.string().regex(/^[a-f0-9]{64}$/);
/** The message always becomes the fixed one of the code. */
export const AppOsErrorSchema = z.strictObject({
  code: AppOsErrorCodeSchema,
  message: z.string(),
  scope: AppOsScopeSchema.optional(),
  installation: AppOsInstallationSchema.optional(),
}).refine((error) => error.code !== "approval_required"
  || (error.installation !== undefined && APP_OS_RISKY_SCOPE_NAMES.some((scope) => scope === error.scope)))
  .overwrite((error) => ({ ...error, message: APP_OS_ERROR_MESSAGES[error.code] }));
export type AppOsErrorBody = { code: AppOsErrorCode; message: string; scope?: AppOsScope; installation?: string };
export type AppOsFailure = { ok: false; error: AppOsErrorBody };
/** A failure reply with the fixed message of its code. An approval challenge always names what to approve. */
export function appOsFailure(code: "approval_required", scope: AppOsRiskyScope, installation: string): AppOsFailure;
export function appOsFailure(code: Exclude<AppOsErrorCode, "approval_required">, scope?: AppOsScope): AppOsFailure;
export function appOsFailure(code: AppOsErrorCode, scope?: AppOsScope, installation?: string): AppOsFailure {
  return { ok: false, error: {
    code, message: APP_OS_ERROR_MESSAGES[code], ...(scope ? { scope } : {}), ...(installation ? { installation } : {}),
  } };
}

export const APP_OS_OPERATION_NAME_MAX_CHARS = 128;
// Domains are lowercase except for the registered Compute Nodes and Setup Import wire names.
// Nested SDK members may use lower camel case.
export const APP_OS_OPERATION_NAME_PATTERN = /^(?:[a-z][a-z0-9_]*|computeNodes|setupImport)(?:\.[a-z][A-Za-z0-9_]*)+$/;
/** Names under `os.` are the host's own. The trusted side of a bridge refuses them from an app as well. */
export const APP_OS_HOST_OPERATION_PREFIX = "os.";
/**
 * Registered operations only hosts call. `kernel.submit` admits `generate()` and
 * `navigate()`, which alone count as declaring `agents.run`.
 */
export const APP_OS_HOST_OPERATIONS = ["kernel.submit"] as const;
export function isAppOsAppOperationName(name: unknown): name is string {
  return typeof name === "string" && name.length <= APP_OS_OPERATION_NAME_MAX_CHARS
    && APP_OS_OPERATION_NAME_PATTERN.test(name) && !name.startsWith(APP_OS_HOST_OPERATION_PREFIX)
    && !(APP_OS_HOST_OPERATIONS as readonly string[]).includes(name);
}
const OperationName = z.string().min(1).max(APP_OS_OPERATION_NAME_MAX_CHARS).regex(APP_OS_OPERATION_NAME_PATTERN);

/**
 * The host supplies `app` and `installation`; an app never does. The
 * installation is the one `os.describe` named before the host loaded the app
 * document, so code of a replaced app cannot use its successor's approvals. A
 * gateway answers another installation with `conflict`. The operation's own
 * schema validates `input`.
 */
export const AppOsCallRequestSchema = z.strictObject({
  app: AppIdentitySchema, operation: OperationName, input: z.unknown(), installation: AppOsInstallationSchema.optional(),
}).refine((request) => request.operation === APP_OS_DESCRIBE_OPERATION || request.installation !== undefined);
export type AppOsCallRequest = { app: string; operation: string; input: unknown; installation?: string };
export const AppOsCallReplySchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), result: z.unknown() }),
  z.strictObject({ ok: z.literal(false), error: AppOsErrorSchema }),
]);
export type AppOsCallReply = { ok: true; result: unknown } | AppOsFailure;

export const APP_OS_OPERATION_STATES = ["available", "needs_approval", "undeclared", "denied", "unavailable"] as const;
export const AppOsOperationStateSchema = z.enum(APP_OS_OPERATION_STATES);
export type AppOsOperationState = z.infer<typeof AppOsOperationStateSchema>;
export const APP_OS_DESCRIBED_OPERATIONS = 256;
export const AppOsDescriptionSchema = z.strictObject({
  version: z.number().int().min(1),
  operations: z.array(z.strictObject({ name: OperationName, state: AppOsOperationStateSchema })).max(APP_OS_DESCRIBED_OPERATIONS),
  /** For the host only; the app-facing client drops it. Absent for an app that cannot use the API. */
  installation: AppOsInstallationSchema.optional(),
  /** The name of that installation, from the same read of its manifest. It is the only name an approval prompt shows. */
  name: z.string().min(1).refine((name) => appOsDisplayName(name, "") === name).optional(),
});
export type AppOsDescription = z.infer<typeof AppOsDescriptionSchema>;

export const AppOsGrantRequestSchema = z.strictObject({
  app: AppIdentitySchema, scope: z.enum(APP_OS_RISKY_SCOPE_NAMES), installation: AppOsInstallationSchema,
});
export type AppOsGrantRequest = z.infer<typeof AppOsGrantRequestSchema>;
export const APP_OS_DISPLAY_NAME_MAX_CHARS = 256;
/**
 * The name a prompt or the permissions list shows. Control and direction
 * characters become spaces, so a name cannot rearrange the text around it.
 */
export function appOsDisplayName(name: string, app: string): string {
  const clean = name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  let short = "";
  for (const character of clean) {
    if (short.length + character.length > APP_OS_DISPLAY_NAME_MAX_CHARS) break;
    short += character;
  }
  return short.trim() || app;
}
export const AppOsGrantListSchema = z.strictObject({
  apps: z.array(z.strictObject({
    app: AppIdentitySchema,
    name: z.string().min(1).max(APP_OS_DISPLAY_NAME_MAX_CHARS),
    scopes: z.array(AppOsScopeSchema).max(AppOsScopeSchema.options.length),
  })).max(MAX_APP_GRANTS_APPS),
});
export type AppOsGrantList = z.infer<typeof AppOsGrantListSchema>;

/** Chosen by the host, unique among one socket's open streams. */
export const AppOsStreamIdSchema = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
/**
 * `closed`: the app or host closed it. `ended`: its source finished.
 * `conflict`: the app was replaced; final for this document.
 */
export const APP_OS_CLOSE_REASONS = ["closed", "ended", "overflow", "denied", "conflict", "unavailable"] as const;
export const AppOsCloseReasonSchema = z.enum(APP_OS_CLOSE_REASONS);
export type AppOsCloseReason = z.infer<typeof AppOsCloseReasonSchema>;

/**
 * `?app=` and `?installation=` are fixed when the socket opens, so no frame
 * carries them. A socket of a replaced app still opens, because a browser
 * cannot read a refused upgrade; each `open` is then answered with `conflict`.
 */
export const AppOsClientFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("open"), id: AppOsStreamIdSchema, operation: OperationName, input: z.unknown() }),
  z.strictObject({ type: z.literal("data"), id: AppOsStreamIdSchema, frame: z.unknown() }),
  z.strictObject({ type: z.literal("close"), id: AppOsStreamIdSchema }),
  z.strictObject({ type: z.literal("ping") }),
]);
export type AppOsClientFrame = z.infer<typeof AppOsClientFrameSchema>;

/**
 * One piece of an event too large for one frame. The `data` of chunks
 * `0..total-1`, joined, is the JSON text of the event. All chunks of one event
 * share one `seq`, a per-stream counter that rises with each chunked event. It
 * is not the terminal's own output sequence.
 */
export const AppOsChunkSchema = z.strictObject({
  type: z.literal("chunk"),
  id: AppOsStreamIdSchema,
  seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  index: z.number().int().min(0).max(APP_OS_SNAPSHOT_MAX_CHUNKS - 1),
  total: z.number().int().min(1).max(APP_OS_SNAPSHOT_MAX_CHUNKS),
  data: z.string().min(1).max(MAX_APP_OS_SNAPSHOT_CHUNK_BYTES)
    .refine((data) => appOsUtf8Bytes(data) <= MAX_APP_OS_SNAPSHOT_CHUNK_BYTES),
});
export type AppOsChunk = z.infer<typeof AppOsChunkSchema>;

/** The operation's `event` schema validates `event`. `error` answers a refused `open`. */
export const AppOsServerFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready") }),
  z.strictObject({ type: z.literal("opened"), id: AppOsStreamIdSchema }),
  z.strictObject({ type: z.literal("event"), id: AppOsStreamIdSchema, event: z.unknown() }),
  AppOsChunkSchema,
  z.strictObject({ type: z.literal("closed"), id: AppOsStreamIdSchema, reason: AppOsCloseReasonSchema }),
  z.strictObject({ type: z.literal("error"), id: AppOsStreamIdSchema, error: AppOsErrorSchema }),
  z.strictObject({ type: z.literal("pong") }),
]);
export type AppOsServerFrame = z.infer<typeof AppOsServerFrameSchema>;

/**
 * Rebuilds chunked events for one stream. Each event's `seq` must be higher
 * than the last one delivered. Any gap, repeat, mix or oversize throws and
 * drops what was collected; the host then closes the stream.
 */
export function createAppOsChunkAssembler(streamId: string) {
  let pending: { seq: number; total: number; parts: string[] } | null = null;
  let deliveredSeq = -1;
  function invalid(): never {
    pending = null;
    throw new Error("Invalid snapshot chunk");
  }
  return Object.freeze({
    push(input: AppOsChunk): { done: false } | { done: true; event: unknown } {
      const parsed = AppOsChunkSchema.safeParse(input);
      if (!parsed.success) return invalid();
      const chunk = parsed.data;
      if (chunk.id !== streamId || chunk.seq <= deliveredSeq) return invalid();
      const current = pending ?? { seq: chunk.seq, total: chunk.total, parts: [] };
      if (chunk.seq !== current.seq || chunk.total !== current.total || chunk.index !== current.parts.length) return invalid();
      current.parts.push(chunk.data);
      pending = current;
      if (current.parts.length < current.total) return { done: false };
      pending = null;
      deliveredSeq = current.seq;
      try { return { done: true, event: JSON.parse(current.parts.join("")) as unknown }; }
      catch (error: unknown) {
        console.warn("[app-os] snapshot rejected", error instanceof Error ? error.name : "UnknownError");
        return invalid();
      }
    },
  });
}
