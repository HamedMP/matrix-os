import type { SettingsPageProps } from "../settings/registry.js";
import { ComputeOnboardingFlow, type ComputeStep } from "./ComputeOnboardingFlow.js";
import { computeNodesClient } from "./default-client.js";

// No post-pairing import hint yet: Bring your setup can only scan the Matrix computer itself until
// matrix-node scans other machines (spec 2798 §4.2), so a hint for the new machine would always fail.

/** The `__add-computer__` surface on every host. */
export function AddComputerSurface() {
  return <ComputeOnboardingFlow client={computeNodesClient()} />;
}

/** The flow step a Settings deep-link tab opens (`computer-diagnostics` → issues). Anything else starts at Add. */
export function computeStepForSettingsTab(tab: string | undefined): ComputeStep {
  return tab === "issues" || tab === "computers" ? tab : "add";
}

/** Settings › Add a computer: the Settings frame names the Add step; later steps (Computers, Diagnostics) carry their own trail (87.3). */
export function AddComputerSettingsPage({ tab }: SettingsPageProps) {
  return <ComputeOnboardingFlow client={computeNodesClient()} initial={computeStepForSettingsTab(tab)} showCrumbs="after-entry" crumbRoot={["Settings"]} embedded />;
}
