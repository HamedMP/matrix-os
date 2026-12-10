import { registerUsageStatusSegment } from "@matrix-os/ui/settings";
import { registerAllowanceStatusSegment } from "@matrix-os/ui/ai-accounts";
import { studioHost } from "@matrix-os/ui/studio";
import { getGatewayUrl } from "@/lib/gateway";
import { createProviderSettingsTransport } from "@/lib/provider-settings-transport";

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
  }, () => studioHost.host.openSettings("usage"));
  // Subscription windows (Claude, Codex…) from this computer's provider snapshot; opens Agents & providers.
  const providers = createProviderSettingsTransport();
  registerAllowanceStatusSegment((signal) => providers.getSnapshot(signal), () => studioHost.host.openSettings("agents-providers"));
}
