import { registerUsageStatusSegment } from "@matrix-os/ui/settings";
import { getGatewayUrl } from "@/lib/gateway";

let registered = false;

/** Web · status-bar spend segment (spec 2792 LC-17), read from this computer. */
export function ensureShellUsageSegment(): void {
  if (registered) return;
  registered = true;
  registerUsageStatusSegment(async (signal) => {
    const timeZone = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const response = await fetch(`${getGatewayUrl()}/api/ai-usage/summary?timeZone=${timeZone}`, {
      credentials: "include",
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    if (!response.ok) throw new Error(`Usage summary unavailable (${response.status})`);
    return response.json();
  });
}
