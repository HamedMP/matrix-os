import { lifecycleFlagEnabled, type LifecycleFlag } from "@matrix-os/contracts/lifecycle";
import { useFeatureFlag, type FeatureFlagSource } from "../feature-flags.js";

/**
 * swarm-stub: client.flags.get(name) from WS-2 (2773 F2). Reads the host's
 * flag list with the WS-2 `MATRIX_FLAGS` rules (`all`, `-name`, parent chain);
 * the dev build passes `NEXT_PUBLIC_MATRIX_FLAGS` on Web. Unset means off.
 */
export function lifecycleFlagsOn(raw: string | undefined | null, flag: LifecycleFlag = "studio_v2_lifecycle"): boolean {
  return lifecycleFlagEnabled(flag, raw);
}

/** The PostHog key of the Studio v2 lifecycle rollout switch. */
export const STUDIO_V2_LIFECYCLE_POSTHOG_KEY = "studio-v2-lifecycle";

/**
 * Repo rule: installed capability (the host's flag list, until WS-2's
 * client.flags lands) AND the PostHog rollout switch through useFeatureFlag.
 * Off while PostHog loads; with no PostHog source (local dev) the capability
 * decides.
 */
export function useLifecycleFlag(source: FeatureFlagSource | undefined, raw: string | undefined | null): boolean {
  const rollout = useFeatureFlag(source, STUDIO_V2_LIFECYCLE_POSTHOG_KEY);
  return lifecycleFlagsOn(raw) && rollout === true;
}
