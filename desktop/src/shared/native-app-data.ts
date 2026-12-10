import { MAX_APP_KV_REQUEST_BYTES } from "@matrix-os/contracts";
import {
  APP_DATA_REQUEST_FAILED,
  AppDataRequestSchema,
  AppDataResultSchema,
  MAX_APP_DATA_CHANGE_LISTENERS,
  decodeAppDataValue,
  encodeAppDataValue,
  type AppDataChange,
  type AppDataRequest,
} from "@matrix-os/contracts/app-data";

/**
 * Electron Desktop half of `MatrixOS.readData`, `writeData` and `onDataChange`,
 * with the web bridge's semantics. Requests go to the main process on
 * `APP_DATA_CHANNEL`, which binds the app identity and posts to the gateway.
 * Changes arrive from the main process, which forwards the gateway's
 * `data:change` events for this app (including this view's own writes).
 */
export interface NativeAppDataDependencies {
  invoke: (request: AppDataRequest) => Promise<unknown>;
  /** Starts delivering this view's change events. Returns a stop function. */
  watchChanges: (listener: (change: AppDataChange) => void) => () => void;
}

type DataChangeCallback = (key: string, app: string) => void;

function failed(error?: unknown): Error {
  if (error !== undefined) console.warn("[native-app-data] request failed", error instanceof Error ? error.name : "UnknownError");
  return new Error(APP_DATA_REQUEST_FAILED);
}

export function createNativeAppData(deps: NativeAppDataDependencies) {
  // One entry per subscription, so the same callback may subscribe twice as on the web.
  const listeners = new Set<{ callback: DataChangeCallback }>();
  let stopWatching: (() => void) | null = null;

  const deliver = (change: AppDataChange) => {
    for (const listener of [...listeners]) {
      try { listener.callback(change.key, change.app); }
      catch (error: unknown) {
        console.warn("[native-app-data] change listener failed", error instanceof Error ? error.name : "UnknownError");
      }
    }
  };

  const send = async (raw: unknown) => {
    const request = AppDataRequestSchema.safeParse(raw);
    if (!request.success) throw failed();
    let reply: unknown;
    try { reply = await deps.invoke(request.data); }
    catch (error: unknown) { throw failed(error); }
    const result = AppDataResultSchema.safeParse(reply);
    if (!result.success || !result.data.ok) throw failed();
    return result.data.value;
  };

  return Object.freeze({
    async readData(key: string): Promise<unknown> {
      return decodeAppDataValue(await send({ action: "read", key }));
    },

    async writeData(key: string, value: unknown): Promise<void> {
      let stored: string;
      try { stored = encodeAppDataValue(value); }
      catch (error: unknown) { throw failed(error); }
      // The main process checks the exact body with the app identity added.
      if (new TextEncoder().encode(stored).byteLength > MAX_APP_KV_REQUEST_BYTES) throw failed();
      await send({ action: "write", key, value: stored });
    },

    onDataChange(callback: DataChangeCallback): () => void {
      if (typeof callback !== "function" || listeners.size >= MAX_APP_DATA_CHANGE_LISTENERS) {
        throw new Error("Data change listeners are unavailable");
      }
      const listener = { callback };
      listeners.add(listener);
      stopWatching ??= deps.watchChanges(deliver);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && stopWatching) {
          stopWatching();
          stopWatching = null;
        }
      };
    },
  });
}
export type NativeAppData = ReturnType<typeof createNativeAppData>;
