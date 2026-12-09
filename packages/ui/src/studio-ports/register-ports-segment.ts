import { createElement } from "react";
import { registerStatusSegment, statusSegments } from "../studio/registry/registries.js";
import { PortsStatusSegment } from "./PortsStatusSegment.js";
import { registerStudioPortsLoader, type StudioPortsLoader } from "./ports-client.js";

export interface PortsSegmentHost {
  /** How this host reaches a computer's gateway (`GET /api/studio/ports`). */
  load: StudioPortsLoader;
  /** The computer the status bar describes; read on each render. */
  computer: () => { id: string; name: string };
  /** Open the URL in a Studio Browser tab routed through that computer; hidden when the host can't. */
  onOpenInBrowser?: (url: string) => void;
}

/** Figma 17.3: "N ports" on the right of the Studio status bar, before the spend segment. Idempotent per host. */
export function registerPortsStatusSegment(host: PortsSegmentHost): () => void {
  if (statusSegments.get("fid-studio-ports")) return () => {};
  const unloader = registerStudioPortsLoader(host.load);
  const unregister = registerStatusSegment({
    id: "fid-studio-ports",
    side: "right",
    order: 35,
    flag: "studio_v2",
    component: function StudioPortsSegment() {
      const computer = host.computer();
      return createElement(PortsStatusSegment, { computerId: computer.id, computerName: computer.name, onOpenInBrowser: host.onOpenInBrowser });
    },
  });
  return () => { unregister(); unloader(); };
}
