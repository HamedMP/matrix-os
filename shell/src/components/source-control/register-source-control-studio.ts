import { registerPortsStatusSegment } from "@matrix-os/ui";
import type { StudioHost } from "@matrix-os/ui/studio";
import { getGatewayUrl } from "@/lib/gateway";

/**
 * WS-5 Studio Source control on Web (program D22): the right-panel Changes tab (Figma 83.7) and the Source
 * control tab (3h.1), behind studio_v2_chat. Idempotent.
 */
export function registerWebSourceControlStudio(_host: StudioHost): void {
  // Honesty (P1, QA 3835b447f6): no Changes tab, Source control tab or ⌘K entry until a real gateway-backed git
  // port exists (fid-files-office is building it). The fixture port showed made-up files with live Commit / Push.
  // When the real port lands, register it here with registerSourceControlStudio(host, createPort, { store }).
  // Figma 17.3 Ports for the page's computer. Web has no "open in a Browser tab at this URL" hand-off yet, and
  // localhost on that computer is not the viewer's machine, so the popover offers Copy link only.
  registerPortsStatusSegment({
    load: async (_computerId, signal) => {
      const response = await fetch(`${getGatewayUrl()}/api/studio/ports`, {
        credentials: "include", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
      if (!response.ok) throw new Error(`Ports unavailable (${response.status})`);
      return response.json();
    },
    computer: () => ({ id: "computer:primary", name: "Main computer" }),
  });
}
