import {
  APP_OS_CALL_PATH, APP_OS_DESCRIBE_OPERATION, APP_OS_HOST_TIMEOUT_MS, AppOsCallReplySchema, AppOsCallRequestSchema,
  AppOsDescriptionSchema, AppOsError, MAX_APP_OS_CALL_INPUT_BYTES, MAX_APP_OS_CALL_REPLY_BYTES, appOsFailure,
  type AppOsCallReply, type AppOsErrorBody, type AppOsFailure, type AppOsTransport,
} from "@matrix-os/contracts/app-os";
import type { ApprovalQueue } from "@matrix-os/ui/app-os";
import { readBoundedJson } from "@/components/app-capability-request";
import { AppOsOpenError, boundedAppOsInput, createAppOsSocket } from "./app-os-socket";

export type AppOsHost = AppOsTransport & { dispose(): void };
export interface AppOsHostOptions {
  /** The host's identity for the app. Nothing the app sends changes it. */
  app: string;
  /** The app window, which can load several documents one after another. */
  viewerId: string;
  documentId: string;
  gatewayUrl: string;
  approvals: ApprovalQueue;
  /** The installed app's name, shown in the prompt. */
  appName(): Promise<string>;
  getWsToken(): Promise<string | null>;
}

/**
 * The App OS API for one loaded app document. Disposing it ends everything the
 * document started. Its replies and errors are for the host: whatever carries
 * them to the app passes them through `appFacingAppOsError` first.
 */
export function createAppOsHost({ app, viewerId, documentId, gatewayUrl, approvals, appName, getWsToken }: AppOsHostOptions): AppOsHost {
  const disposal = new AbortController();
  const socket = createAppOsSocket({ app, gatewayUrl, getWsToken });
  let name: Promise<string> | null = null;

  async function send(operation: string, input: unknown): Promise<AppOsCallReply> {
    try {
      const request = AppOsCallRequestSchema.safeParse({ app, operation, input: boundedAppOsInput(input ?? {}, MAX_APP_OS_CALL_INPUT_BYTES) });
      if (!request.success) return appOsFailure("invalid_request");
      const response = await fetch(`${gatewayUrl}${APP_OS_CALL_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request.data),
        redirect: "error",
        signal: AbortSignal.any([disposal.signal, AbortSignal.timeout(APP_OS_HOST_TIMEOUT_MS)]),
      });
      if (response.status === 401 || response.status === 403) return appOsFailure("denied");
      if (response.status === 413) return appOsFailure("too_large");
      if (!response.ok) return appOsFailure("unavailable");
      const reply = AppOsCallReplySchema.parse(await readBoundedJson(response, MAX_APP_OS_CALL_REPLY_BYTES));
      return reply.ok ? { ok: true, result: reply.result } : reply;
    } catch (error: unknown) {
      if (error instanceof AppOsError && error.code !== "approval_required") return appOsFailure(error.code);
      if (!disposal.signal.aborted) console.warn("[app-os] call unavailable", error instanceof Error ? error.name : "UnknownError");
      return appOsFailure("unavailable");
    }
  }

  /** Null when the owner allowed it, so the caller may try once more. Any other error is the answer. */
  async function refusal(error: AppOsErrorBody): Promise<AppOsFailure | null> {
    const { scope, installation } = error;
    if (error.code !== "approval_required" || !scope || !installation) return { ok: false, error };
    try {
      name ??= appName();
      const shown = await name;
      if (disposal.signal.aborted) return appOsFailure("unavailable");
      const outcome = await approvals.request({ viewerId, documentId, app, name: shown, scope, installation });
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
      return reply.ok ? reply : await refusal(reply.error) ?? send(operation, input);
    },
    async open(operation, input, handlers) {
      try { return await socket.open(operation, input, handlers); }
      catch (error: unknown) {
        if (!(error instanceof AppOsOpenError)) throw error;
        const refused = await refusal(error.body);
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
