import { createBrainClient, type BrainClient } from "@matrix-os/ui/brain";
import { getGatewayUrl } from "@/lib/gateway";

const STREAM_MAX_MS = 30 * 60_000;

/** The Web shell's Brain client: same-origin gateway calls with the session cookie. */
export function createShellBrainClient(baseUrl: string = getGatewayUrl()): BrainClient {
  return createBrainClient({
    fetch: (path, init) => fetch(`${baseUrl}${path}`, {
      method: init.method,
      credentials: "include",
      headers: init.body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
      ...(init.body === undefined ? {} : { body: init.body }),
      signal: init.signal ?? AbortSignal.timeout(15_000),
    }),
    // A stream lives at most 30 min; the store reconnects from its last seq.
    openStream: (path, signal) => fetch(`${baseUrl}${path}`, {
      method: "GET", credentials: "include", headers: { Accept: "text/event-stream" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(STREAM_MAX_MS)]),
    }),
  });
}
