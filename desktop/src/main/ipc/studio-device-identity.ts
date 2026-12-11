import { INVOKE_CHANNELS } from "../../shared/ipc-contract";
import type { LocalStore } from "../persistence/local-store";
import type { SenderAuthorizer } from "./sender-policy";

const CHANNEL = "studio:device-id";

export function registerStudioDeviceIdentityIpc(
  ipc: { handle(channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown>): void },
  store: Pick<LocalStore, "getStudioDeviceId">,
  authorize: SenderAuthorizer,
) {
  const { getStudioDeviceId } = store;
  if (typeof getStudioDeviceId !== "function" || typeof authorize !== "function") throw new Error("Studio device identity unavailable");
  const contract = INVOKE_CHANNELS[CHANNEL];
  ipc.handle(CHANNEL, async (event, payload) => {
    if (!authorize(event, CHANNEL, payload)) throw new Error("invalid request");
    const request = contract.request.safeParse(payload ?? {});
    if (!request.success) throw new Error("invalid request");
    try {
      return contract.response.parse({ deviceId: await getStudioDeviceId(request.data.legacyDeviceId) });
    } catch (error: unknown) {
      console.warn("[studio-device] identity unavailable", error instanceof Error ? error.name : "UnknownError");
      throw new Error("internal error");
    }
  });
}
