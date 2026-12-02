import {
  APP_OS_CALL_PATH, APP_OS_DESCRIBE_OPERATION, APP_OS_HOST_TIMEOUT_MS, AppOsCallReplySchema, AppOsCallRequestSchema,
  AppOsDescriptionSchema, AppOsError, MAX_APP_OS_CALL_REPLY_BYTES, MAX_APP_OS_CALL_REQUEST_BYTES, appOsFailure, appOsUtf8Bytes,
  type AppOsCallReply, type AppOsFailure, type AppOsScope, type AppOsTransport,
} from "@matrix-os/contracts/app-os";
import type { ApprovalQueue } from "@matrix-os/ui/app-os";
import { readBoundedJson } from "@/components/app-capability-request";
import { createAppOsSocket } from "./app-os-socket";

export type AppOsHost = AppOsTransport & { dispose(): void };
export interface AppOsHostOptions {
  /** The host's identity for the app. Nothing the app sends changes it. */
  app: string;
  documentId: string;
  gatewayUrl: string;
  approvals: ApprovalQueue;
  /** The installed app's name, shown in the prompt. */
  appName(): Promise<string>;
  getWsToken(): Promise<string | null>;
}

/** The App OS API for one loaded app document. Disposing it ends everything the document started. */
export function createAppOsHost({ app, documentId, gatewayUrl, approvals, appName, getWsToken }: AppOsHostOptions): AppOsHost {
  const disposal = new AbortController();
  const socket = createAppOsSocket({ app, gatewayUrl, getWsToken });
  let name: Promise<string> | null = null;

  async function send(operation: string, input: unknown): Promise<AppOsCallReply> {
    const request = AppOsCallRequestSchema.safeParse({ app, operation, input: input ?? {} });
    if (!request.success) return appOsFailure("invalid_request");
    const body = JSON.stringify(request.data);
    if (appOsUtf8Bytes(body) > MAX_APP_OS_CALL_REQUEST_BYTES) return appOsFailure("too_large");
    try {
      const response = await fetch(`${gatewayUrl}${APP_OS_CALL_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        redirect: "error",
        signal: AbortSignal.any([disposal.signal, AbortSignal.timeout(APP_OS_HOST_TIMEOUT_MS)]),
      });
      if (response.status === 401 || response.status === 403) return appOsFailure("denied");
      if (response.status === 413) return appOsFailure("too_large");
      if (!response.ok) return appOsFailure("unavailable");
      const reply = AppOsCallReplySchema.parse(await readBoundedJson(response, MAX_APP_OS_CALL_REPLY_BYTES));
      // Only the code and scope pass on. The message an app sees is the fixed one.
      return reply.ok ? { ok: true, result: reply.result } : appOsFailure(reply.error.code, reply.error.scope);
    } catch (error: unknown) {
      if (!disposal.signal.aborted) console.warn("[app-os] call unavailable", error instanceof Error ? error.name : "UnknownError");
      return appOsFailure("unavailable");
    }
  }

  /** Null when the owner allowed it, so the caller may try once more. */
  async function refusal(scope: AppOsScope): Promise<AppOsFailure | null> {
    try {
      name ??= appName();
      const shown = await name;
      if (disposal.signal.aborted) return appOsFailure("unavailable");
      const outcome = await approvals.request(documentId, app, shown, scope);
      if (disposal.signal.aborted) return appOsFailure("unavailable");
      return outcome === "granted" ? null : appOsFailure("denied", scope);
    } catch (error: unknown) {
      console.warn("[app-os] approval unavailable", error instanceof Error ? error.name : "UnknownError");
      return appOsFailure("unavailable");
    }
  }

  return {
    async describe() {
      const reply = await send(APP_OS_DESCRIBE_OPERATION, {});
      if (!reply.ok) throw new AppOsError(reply.error.code);
      return AppOsDescriptionSchema.parse(reply.result);
    },
    async call(operation, input) {
      const reply = await send(operation, input);
      if (reply.ok || reply.error.code !== "approval_required" || !reply.error.scope) return reply;
      return await refusal(reply.error.scope) ?? send(operation, input);
    },
    async open(operation, input, handlers) {
      try { return await socket.open(operation, input, handlers); }
      catch (error: unknown) {
        if (!(error instanceof AppOsError) || error.code !== "approval_required" || !error.scope) throw error;
        const refused = await refusal(error.scope);
        if (refused) throw new AppOsError(refused.error.code, refused.error.scope);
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
