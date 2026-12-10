import { createRabbitTemplateTransferClient, DEFAULT_CALL_TIMEOUT_MS } from "@matrix-os/client";
import { getGatewayUrl } from "./gateway";

/** Call from the signed-in Rabbits document so every request keeps its gateway. */
export function createShellRabbitTemplateTransferClient() {
  const gateway = getGatewayUrl();
  return createRabbitTemplateTransferClient((path, init) =>
    fetch(`${gateway}${path}`, {
      ...init,
      credentials: "same-origin",
      signal: init?.signal ?? AbortSignal.timeout(DEFAULT_CALL_TIMEOUT_MS),
    }));
}
