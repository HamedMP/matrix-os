import type { StudioPort } from "@matrix-os/contracts/studio";
import { listStudioPorts } from "../../studio-ports/ports-client.js";

export type { StudioPort };

/**
 * The dev servers running on a Studio computer (17.3 Ports), for the right panel's Browser preview (B-14).
 * Rejects when the computer can't be asked, so the preview shows its "Couldn't check" state.
 */
export function studioPortsFor(computerId: string): Promise<readonly StudioPort[]> {
  return listStudioPorts(computerId);
}
