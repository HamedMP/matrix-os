import {
  PLATFORM_FEATURE_FLAGS,
  resolveRuntimeSwitch,
  type RuntimeSwitch,
  type ServerFeatureFlags,
} from "../feature-flags/server-flags.js";
import { describeForLog, type MessagingBridgeLogger } from "./errors.js";

/**
 * Messaging bridge rollout switch (spec 2701). Bridge-host settings decide
 * whether the bridge is installed and `MESSAGING_BRIDGE_ALLOWED_HANDLES`
 * stays the phase 0 access boundary; the flag then decides, per owner
 * (Clerk user id), whether an allowlisted owner may use it.
 *
 * | Configured, flag known | Cold start / missing flag / evaluation error | No key configured |
 * | --- | --- | --- |
 * | flag | closed (`not_enabled`) | open (the allowlist alone decides) |
 */
export type MessagingBridgeSwitch = (ownerId: string) => Promise<boolean>;

const BRIDGE: RuntimeSwitch = {
  flag: PLATFORM_FEATURE_FLAGS.messagingBridge, whenUnconfigured: true, whenUnknown: false,
};

export function createMessagingBridgeSwitch(flags: ServerFeatureFlags | undefined, log: MessagingBridgeLogger): MessagingBridgeSwitch {
  return async (ownerId) => {
    try {
      return await resolveRuntimeSwitch(flags, BRIDGE, { distinctId: ownerId });
    } catch (error: unknown) {
      log.warn("[messaging-bridge] rollout flag unavailable; access closed", describeForLog(error));
      return false;
    }
  };
}
