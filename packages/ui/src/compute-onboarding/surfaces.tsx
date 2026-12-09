import type { SettingsPageProps } from "../settings/registry.js";
import { ComputeOnboardingFlow } from "./ComputeOnboardingFlow.js";
import { computeNodesClient } from "./default-client.js";

// No post-pairing import hint yet: Bring your setup can only scan the Matrix computer itself until
// matrix-node scans other machines (spec 2798 §4.2), so a hint for the new machine would always fail.

/** The `__add-computer__` surface on every host. */
export function AddComputerSurface() {
  return <ComputeOnboardingFlow client={computeNodesClient()} />;
}

/** Settings › Add a computer: the Settings frame draws the breadcrumb. */
export function AddComputerSettingsPage(_props: SettingsPageProps) {
  return <ComputeOnboardingFlow client={computeNodesClient()} showCrumbs={false} embedded />;
}
