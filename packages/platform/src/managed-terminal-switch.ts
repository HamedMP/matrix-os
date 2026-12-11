import { PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch, type ServerFeatureFlags } from "./feature-flags/server-flags.js";

export function managedTerminalControlRolledOut(serverFlags: ServerFeatureFlags | undefined, ownerId: string) {
  return resolveRuntimeSwitch(serverFlags, {
    flag: PLATFORM_FEATURE_FLAGS.managedTerminalControl,
    whenUnconfigured: false,
    whenUnknown: false,
  }, { distinctId: ownerId });
}
