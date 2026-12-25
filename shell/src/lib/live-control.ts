import { getGatewayUrl } from "@/lib/gateway";

const REQUEST_TIMEOUT_MS = 10_000;

/** Whether this computer offers Live Control, from its gateway. */
export async function loadShellLiveControlCapabilities(signal: AbortSignal): Promise<unknown> {
  const response = await fetch(`${getGatewayUrl()}/api/live-control/capabilities`, {
    credentials: "same-origin", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  });
  if (!response.ok) throw new Error("Live Control capabilities unavailable");
  return response.json();
}
