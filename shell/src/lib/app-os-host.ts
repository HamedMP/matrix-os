import {
  APP_OS_CALL_PATH, APP_OS_DESCRIBE_OPERATION, APP_OS_HOST_TIMEOUT_MS, AppOsCallReplySchema, AppOsCallRequestSchema,
  AppOsDescriptionSchema, AppOsError, MAX_APP_OS_CALL_INPUT_BYTES, MAX_APP_OS_CALL_REPLY_BYTES, appOsDisplayName, appOsFailure,
  type AppOsCallReply, type AppOsCallRequest, type AppOsDescription, type AppOsErrorBody, type AppOsFailure, type AppOsTransport,
} from "@matrix-os/contracts/app-os";
import type { ApprovalQueue } from "@matrix-os/ui/app-os";
import { readBoundedJson } from "@/components/app-capability-request";
import { AppOsOpenError, boundedAppOsInput, createAppOsSocket } from "./app-os-socket";

/** How long the load of an app waits for `readAppOsBinding`. */
export const APP_OS_BINDING_TIMEOUT_MS = 5_000;
/** What `os.describe` said before a document loaded. Null: it failed. Without an installation the app cannot use the API. */
export type AppOsBinding = AppOsDescription | null;

export type AppOsHost = AppOsTransport & { dispose(): void };
export interface AppOsHostOptions {
  /** The host's identity for the app. Nothing the app sends changes it. */
  app: string;
  /** The app window, which can load several documents one after another. */
  viewerId: string;
  documentId: string;
  gatewayUrl: string;
  /** Fixed for the document. Only its installation is ever used, and nothing is tried again with a newer one. */
  binding: AppOsBinding;
  approvals: ApprovalQueue;
  /** The installed app's name, shown in the prompt. */
  appName(): Promise<string>;
  getWsToken(): Promise<string | null>;
}

async function postCall(gatewayUrl: string, request: AppOsCallRequest, signal: AbortSignal): Promise<AppOsCallReply> {
  const parsed = AppOsCallRequestSchema.safeParse(request);
  if (!parsed.success) return appOsFailure("invalid_request");
  const response = await fetch(`${gatewayUrl}${APP_OS_CALL_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(parsed.data),
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(APP_OS_HOST_TIMEOUT_MS)]),
  });
  if (response.status === 401 || response.status === 403) return appOsFailure("denied");
  if (response.status === 413) return appOsFailure("too_large");
  if (!response.ok) return appOsFailure("unavailable");
  const reply = AppOsCallReplySchema.parse(await readBoundedJson(response, MAX_APP_OS_CALL_REPLY_BYTES));
  return reply.ok ? { ok: true, result: reply.result } : reply;
}

/** Asks which installation is there now. A host does this before it loads an app document. Never rejects. */
export async function readAppOsBinding({ app, gatewayUrl }: { app: string; gatewayUrl: string }): Promise<AppOsBinding> {
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => { deadline.abort(); resolve(null); }, APP_OS_BINDING_TIMEOUT_MS);
  });
  async function read(): Promise<AppOsBinding> {
    try {
      const reply = await postCall(gatewayUrl, { app, operation: APP_OS_DESCRIBE_OPERATION, input: {} }, deadline.signal);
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
export function createAppOsHost({ app, viewerId, documentId, gatewayUrl, binding, approvals, appName, getWsToken }: AppOsHostOptions): AppOsHost {
  const disposal = new AbortController();
  const installation = binding?.installation;
  const socket = createAppOsSocket({ app, installation: installation ?? "", gatewayUrl, getWsToken });
  const unbound = binding ? "denied" : "unavailable";
  let name: Promise<string> | null = null;

  async function send(operation: string, input: unknown): Promise<AppOsCallReply> {
    if (!installation) return appOsFailure(unbound);
    try {
      return await postCall(gatewayUrl, { app, operation, input: boundedAppOsInput(input ?? {}, MAX_APP_OS_CALL_INPUT_BYTES), installation }, disposal.signal);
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
    try {
      name ??= appName();
      const shown = appOsDisplayName(await name, app);
      if (disposal.signal.aborted) return appOsFailure("unavailable");
      const outcome = await approvals.request({ viewerId, documentId, app, name: shown, scope, installation, since });
      if (disposal.signal.aborted) return appOsFailure("unavailable");
      return outcome === "granted" ? null : appOsFailure("denied", scope);
    } catch (error: unknown) {
      console.warn("[app-os] approval unavailable", error instanceof Error ? error.name : "UnknownError");
      return appOsFailure("unavailable");
    }
  }

  return {
    async describe() {
      if (binding && !installation) return binding;
      const reply = await send(APP_OS_DESCRIBE_OPERATION, {});
      if (!reply.ok) throw new AppOsError(reply.error.code);
      const { version, operations } = AppOsDescriptionSchema.parse(reply.result);
      return { version, operations };
    },
    async call(operation, input) {
      const since = approvals.mark();
      const reply = await send(operation, input);
      return reply.ok ? reply : await refusal(reply.error, since) ?? send(operation, input);
    },
    async open(operation, input, handlers) {
      if (!installation) throw new AppOsError(unbound);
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
