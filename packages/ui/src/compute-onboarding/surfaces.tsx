import type { SettingsPageProps } from "../settings/registry.js";
import { ComputeOnboardingFlow, type ComputeStep } from "./ComputeOnboardingFlow.js";
import { ADD_COMPUTER_TITLE, computeNodesClient } from "./default-client.js";

/** Settings › Computers (3g.8, page id "runtime" on Web and Electron): where the computer list lives in Settings. */
export const SETTINGS_COMPUTERS_PAGE = "runtime";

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

/**
 * Settings › Add a computer. The computer list is Settings › Computers (3g.8), so every way to it opens that page
 * (header and nav move with it); the steps that stay here are named under Add a computer, as the header is.
 */
export function AddComputerSettingsPage({ tab, onNavigate }: SettingsPageProps) {
  return <ComputeOnboardingFlow client={computeNodesClient()} initial={computeStepForSettingsTab(tab)} showCrumbs="after-entry"
    crumbRoot={["Settings"]} trailBase={ADD_COMPUTER_TITLE} onComputers={onNavigate ? () => onNavigate(SETTINGS_COMPUTERS_PAGE) : undefined} embedded />;
}
