import type { ComputeNodesClient } from "@matrix-os/client";
import { ComputeOnboardingFlow } from "./ComputeOnboardingFlow.js";
import { computeNodesClient } from "./default-client.js";

/**
 * Settings › Computers (Figma 87.3 `3381:231989`): the paired matrix-node machines, with "+ Add" leading into
 * the pairing wizard in place. Settings draws its own breadcrumb. Nothing renders while the flag is off.
 */
export function ComputeNodesSettingsPanel({ enabled, client }: { enabled: boolean; client?: ComputeNodesClient }) {
  if (!enabled) return null;
  return <ComputeOnboardingFlow client={client ?? computeNodesClient()} initial="computers" showCrumbs={false} embedded />;
}
