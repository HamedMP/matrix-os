import {
  APP_OFFICE_HOME_CHANNEL,
  OFFICE_BRIDGE_REPLY_SCHEMAS,
  OFFICE_HOME_BRIDGE_PATH,
  OFFICE_HOME_REPLY_MAX_BYTES,
  OFFICE_HOME_TIMEOUT_MS,
  OfficeBridgeAnyInputSchema,
  OfficeBridgeRequestSchema,
  OfficeHomeErrorBodySchema,
  officeBridgeRequestBytes,
  officeHomeErrorBody,
  officeHomeErrorCodeForStatus,
  type OfficeBridgeAnyInput,
} from "@matrix-os/contracts/office-home";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { readBoundedResponse, type CapabilitySender, type NativeAppRequesterOptions } from "./native-app-capabilities";
import { postJson, senderOf, withDeadline, type NativeAppFilesIdentity } from "./native-app-files";

/** Office home requests one app may have waiting at once (the gateway admits 4 per app). */
export const MAX_PENDING_OFFICE_HOME_REQUESTS = 4;
/** Apps tracked at once; the office apps are four, so this never evicts a live count. */
const MAX_TRACKED_OFFICE_APPS = 32;

export interface NativeAppOfficeHomeRequester {
  /** Resolves with the reply body or an `officeHomeErrorBody`; never rejects. */
  officeHome(app: string, input: OfficeBridgeAnyInput, signal?: AbortSignal): Promise<unknown>;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

/**
 * Gateway transport of `MatrixOS.officeHome` on Electron Desktop (spec 2788
 * §5). Owner credentials stay in the main process; only Docs and Sheets get a
 * request through, and only the contract's reply shape crosses to the app.
 */
export function createNativeAppOfficeHomeRequester(options: NativeAppRequesterOptions): NativeAppOfficeHomeRequester {
  return {
    async officeHome(app, rawInput, senderSignal) {
      if (!["docs", "sheets", "calendar", "mail"].includes(app)) return officeHomeErrorBody("forbidden");
      const input = OfficeBridgeAnyInputSchema.safeParse(rawInput);
      if (!input.success) return officeHomeErrorBody("invalid_request");
      const request = OfficeBridgeRequestSchema.safeParse({ app, input: input.data });
      if (!request.success) return officeHomeErrorBody("forbidden");
      const { kind } = input.data;
      const body = JSON.stringify(request.data);
      if (Buffer.byteLength(body) > officeBridgeRequestBytes(kind)) return officeHomeErrorBody("too_large");
      try {
        return await withDeadline(OFFICE_HOME_TIMEOUT_MS, senderSignal, async (signal) => {
          const response = await postJson(options, OFFICE_HOME_BRIDGE_PATH, body, signal);
          const reply = await readBoundedResponse(response, signal, OFFICE_HOME_REPLY_MAX_BYTES).catch((error: unknown) => {
            console.warn("[native-app-office-home] reply unavailable", errorName(error));
            return null;
          });
          if (!response.ok) {
            const failure = OfficeHomeErrorBodySchema.safeParse(reply);
            return officeHomeErrorBody(failure.success ? failure.data.error.code : officeHomeErrorCodeForStatus(response.status));
          }
          const parsed = OFFICE_BRIDGE_REPLY_SCHEMAS[kind].safeParse(reply);
          return parsed.success ? parsed.data : officeHomeErrorBody("unavailable");
        });
      } catch (error: unknown) {
        console.warn("[native-app-office-home] request failed", errorName(error));
        return officeHomeErrorBody("unavailable");
      }
    },
  };
}

/**
 * Registers `APP_OFFICE_HOME_CHANNEL`. The app identity always comes from the
 * registration of the sending app view, never from the request, and a reply is
 * delivered only while the same registration is current.
 */
export function registerNativeAppOfficeHomeIpc(
  ipcMain: Pick<IpcMain, "handle">,
  requester: NativeAppOfficeHomeRequester,
  authorize: (sender: CapabilitySender) => NativeAppFilesIdentity,
): void {
  // Counted per app, so Docs thumbnails never use up Calendar's slots.
  const pending = new Map<string, number>();
  ipcMain.handle(APP_OFFICE_HOME_CHANNEL, async (event: IpcMainInvokeEvent, rawInput: unknown) => {
    let sender: CapabilitySender;
    let identity: NativeAppFilesIdentity;
    try {
      sender = senderOf(event);
      identity = authorize(sender);
    } catch (error: unknown) {
      console.warn("[native-app-office-home] request refused", errorName(error));
      return officeHomeErrorBody("forbidden");
    }
    const input = OfficeBridgeAnyInputSchema.safeParse(rawInput);
    if (!input.success) return officeHomeErrorBody("invalid_request");
    const app = identity.appIdentity;
    const inFlight = pending.get(app) ?? 0;
    if (inFlight >= MAX_PENDING_OFFICE_HOME_REQUESTS) return officeHomeErrorBody("unavailable");
    if (inFlight === 0 && pending.size >= MAX_TRACKED_OFFICE_APPS) return officeHomeErrorBody("unavailable");
    pending.set(app, inFlight + 1);
    try {
      const reply = await requester.officeHome(identity.appIdentity, input.data, identity.controller.signal);
      let current = false;
      try { current = authorize(sender) === identity; }
      catch (error: unknown) { console.warn("[native-app-office-home] app view changed", errorName(error)); }
      return current ? reply : officeHomeErrorBody("unavailable");
    } finally {
      const left = (pending.get(app) ?? 1) - 1;
      if (left <= 0) pending.delete(app);
      else pending.set(app, left);
    }
  });
}
