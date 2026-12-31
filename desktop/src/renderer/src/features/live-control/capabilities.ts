import type { ApiClient } from "../../lib/api";

const REQUEST_TIMEOUT_MS = 10_000;

/** Whether the selected computer offers Live Control, from its gateway. */
export async function loadDesktopLiveControlCapabilities(api: ApiClient, signal: AbortSignal): Promise<unknown> {
  const response = await api.fetchGateway(`${api.baseUrl.replace(/\/+$/, "")}/api/live-control/capabilities`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  });
  if (!response.ok) throw new Error("Live Control capabilities unavailable");
  return response.json();
}
