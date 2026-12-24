import { assertCodexNativeLoginSelection } from "./codex-native-login-completion.js";
import { assertClaudeNativeLoginSelection } from "./claude-native-login-completion.js";
import { assertClaudeKeyConnectionSelection } from "./claude-key-connection-completion.js";
import type { AiProviderSnapshotV3, ProviderSettingsMutation, ProviderSettingsSnapshot } from "@matrix-os/contracts";
import type { HarnessConfiguration } from "./provider-settings-persistence.js";
import { ProviderSettingsStoreError } from "./provider-settings-errors.js";

const SPECIALIZED_DRIVER_IDS = { claude: "claude_code", codex: "codex", antigravity: "antigravity" } as const;

export function isSpecializedHarness(harness: HarnessConfiguration): boolean {
  return Object.hasOwn(SPECIALIZED_DRIVER_IDS, harness.harness);
}

/** Fixed native harnesses expose owner enablement only, never generic route writes. */
export function assertSpecializedHarnessEnablement(input: {
  harness: HarnessConfiguration;
  mutation: ProviderSettingsMutation;
  canonical: AiProviderSnapshotV3;
  snapshot?: ProviderSettingsSnapshot;
  claudeNativeCompletion?: boolean;
  claudeKeyCompletion?: boolean;
  codexNativeCompletion?: boolean;
}): void {
  const keySelection = input.claudeKeyCompletion === true && input.harness.harness === "claude";
  const nativeSelection = keySelection || input.claudeNativeCompletion === true && input.harness.harness === "claude"
    || input.codexNativeCompletion === true && input.harness.harness === "codex";
  if (nativeSelection) {
    if (!input.snapshot) throw new ProviderSettingsStoreError("runtime_unavailable", 503);
    (keySelection ? assertClaudeKeyConnectionSelection : input.harness.harness === "codex" ? assertCodexNativeLoginSelection : assertClaudeNativeLoginSelection)({ mutation: input.mutation, snapshot: input.snapshot });
  } else if (input.mutation.type !== "set_harness_enabled") {
    throw new ProviderSettingsStoreError("runtime_unavailable", 503);
  }
  const driverId = (SPECIALIZED_DRIVER_IDS as Partial<Record<HarnessConfiguration["harness"], string>>)[input.harness.harness];
  if (input.harness.route.kind !== "fixed" || input.harness.driverId !== driverId) {
    throw new ProviderSettingsStoreError("invalid_route", 400);
  }
  // Disabling survives runtime loss. Enabling records intent, without asserting
  // remote access, changing native authentication, or acquiring a credential.
  if ((nativeSelection || (input.mutation.type === "set_harness_enabled" && input.mutation.enabled))
    && input.canonical.drivers.find((driver) => driver.id === driverId)?.installState !== "installed") {
    throw new ProviderSettingsStoreError("runtime_unavailable", 503);
  }
}
