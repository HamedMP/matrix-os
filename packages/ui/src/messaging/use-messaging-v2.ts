import { useFeatureFlag, type FeatureFlagSource } from "../feature-flags.js";

/**
 * swarm-stub: client.flags.get("studio_v2_messaging") from WS-2 (`packages/contracts/src/public-api/flags.ts`).
 * Until the SDK lands, the surface's PostHog source decides. Both the program flag and the
 * workstream flag must be on; null while flags load. With no source (local dev) it is on.
 */
export const MESSAGING_V2_POSTHOG_FLAGS = ["studio-v2", "studio-v2-messaging"] as const;

export function useMessagingV2(source?: FeatureFlagSource): boolean | null {
  const program = useFeatureFlag(source, MESSAGING_V2_POSTHOG_FLAGS[0]);
  const workstream = useFeatureFlag(source, MESSAGING_V2_POSTHOG_FLAGS[1]);
  if (program === null || workstream === null) return null;
  return program && workstream;
}
