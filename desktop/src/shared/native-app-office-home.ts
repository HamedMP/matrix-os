import {
  APP_OFFICE_HOME_CHANNEL,
  OFFICE_HOME_ERROR_MESSAGES,
  createOfficeHomeClient,
  isOfficeHomeBridgeError,
  type OfficeBridgeAnyInput,
  type OfficeHomeErrorCode,
} from "@matrix-os/contracts/office-home";

/**
 * Electron Desktop half of `MatrixOS.officeHome` (spec 2788 §5). Requests go
 * to the main process on `APP_OFFICE_HOME_CHANNEL`, which binds the app
 * identity and posts to the gateway office bridge. The native `gatewayFetch`
 * allowlist is not involved.
 */
export { APP_OFFICE_HOME_CHANNEL };

/** `contextBridge` drops an error's name and code, so the preload returns results and the page world rethrows. */
export type NativeAppOfficeHomeResult<T> = { ok: true; value: T } | { ok: false; code: OfficeHomeErrorCode; message: string };

async function settle<T>(run: () => Promise<T>): Promise<NativeAppOfficeHomeResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error: unknown) {
    if (!isOfficeHomeBridgeError(error)) console.warn("[native-app-office-home] request failed", error instanceof Error ? error.name : "UnknownError");
    const code: OfficeHomeErrorCode = isOfficeHomeBridgeError(error) ? error.code : "unavailable";
    return { ok: false, code, message: OFFICE_HOME_ERROR_MESSAGES[code] };
  }
}

/** The object the preload exposes as `officeHome`. */
export function createNativeAppOfficeHomeBridge(invoke: (input: OfficeBridgeAnyInput) => Promise<unknown>) {
  const client = createOfficeHomeClient(invoke);
  return Object.freeze({
    enabled: () => settle(() => client.enabled()),
    list: (request: Parameters<typeof client.list>[0]) => settle(() => client.list(request)),
    touch: (request: Parameters<typeof client.touch>[0]) => settle(() => client.touch(request)),
    pin: (request: Parameters<typeof client.pin>[0]) => settle(() => client.pin(request)),
    remove: (request: Parameters<typeof client.remove>[0]) => settle(() => client.remove(request)),
    restore: (request: Parameters<typeof client.restore>[0]) => settle(() => client.restore(request)),
    import: (entries: Parameters<typeof client.import>[0]) => settle(() => client.import(entries)),
    thumbnail: (path: string) => settle(() => client.thumbnail(path)),
  });
}
export type NativeAppOfficeHomeBridge = ReturnType<typeof createNativeAppOfficeHomeBridge>;
