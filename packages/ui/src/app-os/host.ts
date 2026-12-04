import {
  APP_OS_DESCRIBE_OPERATION, AppOsCallReplySchema, AppOsCallRequestSchema,
  APP_OS_ERROR_MESSAGES, AppOsDescriptionSchema, AppOsError, MAX_APP_OS_CALL_INPUT_BYTES, appOsFailure,
  type AppOsCallReply, type AppOsCallRequest, type AppOsDescription, type AppOsErrorCode, type AppOsScope, type AppOsErrorBody, type AppOsFailure, type AppOsTransport,
} from "@matrix-os/contracts/app-os";
import type { ApprovalQueue } from "./approval-queue.js";
import { AppOsOpenError, boundedAppOsInput, createAppOsSocket, type AppOsWebSocket } from "./socket.js";

/** What an app may see of an error. The installation stays with the host. */
export function appFacingAppOsError(error: { code: AppOsErrorCode; scope?: AppOsScope }) {
  return { code: error.code, message: APP_OS_ERROR_MESSAGES[error.code], ...(error.scope ? { scope: error.scope } : {}) };
}
export function appFacingAppOsReply(reply: AppOsCallReply) {
  return reply.ok ? { ok: true as const, result: reply.result } : { ok: false as const, error: appFacingAppOsError(reply.error) };
}

/** How long the load of an app waits for `readAppOsBinding`. A gateway can be slow for several seconds while the shell itself loads. */
export const APP_OS_BINDING_TIMEOUT_MS = 15_000;
/** What `os.describe` said before a document loaded. Null: it failed. Without an installation the app cannot use the API. */
export type AppOsBinding = AppOsDescription | null;

export type AppOsHost = AppOsTransport & { dispose(): void };
export interface AppOsHostOptions {
  /** The host's identity for the app. Nothing the app sends changes it. */
  app: string;
  /** The app window, which can load several documents one after another. */
  viewerId: string;
  documentId: string;
  /** Fixed for the document. Only its installation and name are ever used, and nothing is tried again with newer ones. */
  binding: AppOsBinding;
  /**
   * Called on each use of the API while the read before the load had failed. The owner reads again,
   * and loads the app again when it names an installation, so the document never takes a newer one.
   */
  onUnbound?(): void;
  approvals: ApprovalQueue;
  /** Posts to `/api/app-os/call` within the host deadline, following no redirect. `reply` is the JSON of a 200, read within the reply limit. */
  post(body: string, signal: AbortSignal): Promise<{ status: number; reply?: unknown }>;
  /** Connects to `/ws/app-os` for this app and the installation it is given. */
  openSocket(installation: string, signal: AbortSignal): Promise<AppOsWebSocket>;
}

async function postCall(post: AppOsHostOptions["post"], request: AppOsCallRequest, signal: AbortSignal): Promise<AppOsCallReply> {
  const parsed = AppOsCallRequestSchema.safeParse(request);
  if (!parsed.success) return appOsFailure("invalid_request");
  const response = await post(JSON.stringify(parsed.data), signal);
  if (response.status === 401 || response.status === 403) return appOsFailure("denied");
  if (response.status === 413) return appOsFailure("too_large");
  if (response.status !== 200) return appOsFailure("unavailable");
  const reply = AppOsCallReplySchema.parse(response.reply);
  return reply.ok ? { ok: true, result: reply.result } : reply;
}

/** Asks which installation is there now. A host does this before it loads an app document. Never rejects. */
export async function readAppOsBinding({ app, post }: Pick<AppOsHostOptions, "app" | "post">): Promise<AppOsBinding> {
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => { deadline.abort(); resolve(null); }, APP_OS_BINDING_TIMEOUT_MS);
  });
  async function read(): Promise<AppOsBinding> {
    try {
      const reply = await postCall(post, { app, operation: APP_OS_DESCRIBE_OPERATION, input: {} }, deadline.signal);
      return reply.ok ? AppOsDescriptionSchema.parse(reply.result) : null;
    } catch (error: unknown) {
      console.warn("[app-os] installation unavailable", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  }
  try { return await Promise.race([read(), late]); }
  finally { clearTimeout(timer); }
}

/**
 * The App OS API for one loaded app document. Disposing it ends everything the
 * document started. Its replies and errors are for the host: whatever carries
 * them to the app passes them through `appFacingAppOsError` first.
 */
export function createAppOsHost({ app, viewerId, documentId, binding, onUnbound, approvals, post, openSocket }: AppOsHostOptions): AppOsHost {
  const disposal = new AbortController();
  const { installation, name } = binding ?? {};
  // The gateway denies every operation of an app that cannot use the API. Any other state means it could not name the installation.
  const unbound = binding?.operations.every(({ state }) => state === "denied") ? "denied" : "unavailable";
  const unboundError = (): typeof unbound => {
    if (unbound === "unavailable" && !binding) onUnbound?.();
    return unbound;
  };
  let advertised = new Set(binding?.operations.map(({ name }) => name));
  const socket = createAppOsSocket({
    openSocket: (signal) => installation ? openSocket(installation, signal) : Promise.reject(new AppOsError(unboundError())),
    advertises: (operation) => advertised.has(operation),
  });

  async function send(operation: string, input: unknown): Promise<AppOsCallReply> {
    if (!installation) return appOsFailure(unboundError());
    try {
      return await postCall(post, { app, operation, input: boundedAppOsInput(input ?? {}, MAX_APP_OS_CALL_INPUT_BYTES), installation }, disposal.signal);
    } catch (error: unknown) {
      if (error instanceof AppOsError && error.code !== "approval_required") return appOsFailure(error.code);
      if (!disposal.signal.aborted) console.warn("[app-os] call unavailable", error instanceof Error ? error.name : "UnknownError");
      return appOsFailure("unavailable");
    }
  }

  /** Null when the owner allowed it, so the caller may try once more. Any other error is the answer. */
  async function refusal(error: AppOsErrorBody, since: number): Promise<AppOsFailure | null> {
    const { scope } = error;
    if (error.code !== "approval_required" || !scope || !installation) return { ok: false, error };
    if (error.installation !== installation) return appOsFailure("conflict");
    if (!name || disposal.signal.aborted) return appOsFailure("unavailable");
    try {
      const outcome = await approvals.request({ viewerId, documentId, app, name, scope, installation, since });
      if (disposal.signal.aborted) return appOsFailure("unavailable");
      return outcome === "granted" ? null : appOsFailure("denied", scope);
    } catch (error: unknown) {
      console.warn("[app-os] approval unavailable", error instanceof Error ? error.name : "UnknownError");
      return appOsFailure("unavailable");
    }
  }

  return {
    async describe() {
      if (binding && !installation) return { version: binding.version, operations: binding.operations };
      const reply = await send(APP_OS_DESCRIBE_OPERATION, {});
      if (!reply.ok) throw new AppOsError(reply.error.code);
      const { version, operations } = AppOsDescriptionSchema.parse(reply.result);
      advertised = new Set(operations.map((operation) => operation.name));
      return { version, operations };
    },
    async call(operation, input) {
      const since = approvals.mark();
      const reply = await send(operation, input);
      return reply.ok ? reply : await refusal(reply.error, since) ?? send(operation, input);
    },
    async open(operation, input, handlers) {
      const since = approvals.mark();
      try { return await socket.open(operation, input, handlers); }
      catch (error: unknown) {
        if (!(error instanceof AppOsOpenError)) throw error;
        const refused = await refusal(error.body, since);
        if (refused) throw new AppOsOpenError(refused.error);
        return socket.open(operation, input, handlers);
      }
    },
    dispose() {
      disposal.abort();
      approvals.disposeDocument(documentId);
      socket.dispose();
    },
  };
}
