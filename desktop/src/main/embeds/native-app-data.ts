import { AppIdentitySchema, MAX_APP_DATABASE_REPLY_BYTES } from "@matrix-os/contracts";
import {
  APP_DATA_CHANNEL,
  APP_DATA_TIMEOUT_MS,
  AppDataRequestSchema,
  isAppDataRequestWithinLimit,
  type AppDataRequest,
  type AppDataResult,
} from "@matrix-os/contracts/app-data";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { z } from "zod/v4";
import { readBoundedResponse, type CapabilitySender, type NativeAppRequesterOptions } from "./native-app-capabilities";
import { postJson, senderOf, withDeadline, type NativeAppFilesIdentity } from "./native-app-files";

/** Concurrent key-value requests across all app views. */
const MAX_PENDING_DATA_REQUESTS = 16;
const REFUSED: AppDataResult = Object.freeze({ ok: false });
const ReadReplySchema = z.object({ value: z.unknown() });

export interface NativeAppDataRequester {
  /** Reads or writes one key of `app`. Resolves with a result; never rejects. */
  data(app: string, request: AppDataRequest, signal?: AbortSignal): Promise<AppDataResult>;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

/** Gateway transport for `MatrixOS.readData`/`writeData`. Owner credentials stay in the main process. */
export function createNativeAppDataRequester(options: NativeAppRequesterOptions): NativeAppDataRequester {
  return {
    async data(app, rawRequest, senderSignal) {
      const identity = AppIdentitySchema.safeParse(app);
      const request = AppDataRequestSchema.safeParse(rawRequest);
      if (!identity.success || !request.success || !isAppDataRequestWithinLimit(identity.data, request.data)) return REFUSED;
      try {
        return await withDeadline(APP_DATA_TIMEOUT_MS, senderSignal, async (signal) => {
          const response = await postJson(options, "/api/bridge/data", JSON.stringify({ ...request.data, app: identity.data }), signal);
          if (!response.ok) {
            await response.body?.cancel();
            return REFUSED;
          }
          // Same reply budget the web shell gives this route.
          const reply = await readBoundedResponse(response, signal, MAX_APP_DATABASE_REPLY_BYTES);
          if (request.data.action === "write") return { ok: true };
          const parsed = ReadReplySchema.safeParse(reply);
          return parsed.success ? { ok: true, value: parsed.data.value } : REFUSED;
        });
      } catch (error: unknown) {
        console.warn("[native-app-data] request failed", errorName(error));
        return REFUSED;
      }
    },
  };
}

/**
 * Registers `APP_DATA_CHANNEL`. `authorize` returns the registration of the
 * sending app view or throws; the app identity always comes from it, never
 * from the request. A reply is delivered only while that registration is current.
 */
export function registerNativeAppDataIpc(
  ipcMain: Pick<IpcMain, "handle">,
  requester: NativeAppDataRequester,
  authorize: (sender: CapabilitySender) => NativeAppFilesIdentity,
): void {
  let pending = 0;
  const isCurrent = (sender: CapabilitySender, identity: NativeAppFilesIdentity) => {
    try { return authorize(sender) === identity; }
    catch (error: unknown) {
      console.warn("[native-app-data] app view changed", errorName(error));
      return false;
    }
  };

  ipcMain.handle(APP_DATA_CHANNEL, async (event: IpcMainInvokeEvent, rawRequest: unknown) => {
    let sender: CapabilitySender;
    let identity: NativeAppFilesIdentity;
    try {
      sender = senderOf(event);
      identity = authorize(sender);
    } catch (error: unknown) {
      console.warn("[native-app-data] request refused", errorName(error));
      return REFUSED;
    }
    const request = AppDataRequestSchema.safeParse(rawRequest);
    if (!request.success || pending >= MAX_PENDING_DATA_REQUESTS) return REFUSED;
    pending++;
    try {
      const result = await requester.data(identity.appIdentity, request.data, identity.controller.signal);
      return isCurrent(sender, identity) ? result : REFUSED;
    } catch (error: unknown) {
      console.warn("[native-app-data] request failed", errorName(error));
      return REFUSED;
    } finally {
      pending--;
    }
  });
}
