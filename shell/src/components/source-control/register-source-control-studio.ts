import { createFixtureSourceControlPort, registerPortsStatusSegment, registerSourceControlStudio } from "@matrix-os/ui";
import type { StudioHost } from "@matrix-os/ui/studio";
import { webAgentsInbox } from "@/components/agents/shared";
import { getGatewayUrl } from "@/lib/gateway";

/**
 * WS-5 Studio Source control on Web (program D22): the right-panel Changes tab (Figma 83.7) and the Source
 * control tab (3h.1), behind studio_v2_chat. Idempotent.
 */
export function registerWebSourceControlStudio(host: StudioHost): void {
  // swarm-stub: source-control backend (WS-5, D22) — wire to gateway git routes after the skeleton
  // 3h.4: diff-line comments are batched to this computer's live agents through the Agents inbox.
  registerSourceControlStudio(host, () => createFixtureSourceControlPort(), { store: () => webAgentsInbox.store() });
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
