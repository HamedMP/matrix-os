import { useFeatureFlag, type FeatureFlagSource } from "../feature-flags.js";

/** Program flag names (spec 2780 interfaces). swarm-stub: STUDIO_V2_FLAGS from WS-2 (`contracts/public-api/flags.ts`). */
export const STUDIO_V2_FLAG = "studio_v2";
export const STUDIO_V2_CHAT_FLAG = "studio_v2_chat";

/**
 * WS-5 UI is visible only when `studio_v2` && `studio_v2_chat`. With no flag source (local dev, self-host) both
 * read as on and the server's own gate decides; while PostHog loads (null) the feature stays hidden.
 */
export function useStudioV2Chat(source: FeatureFlagSource | undefined): boolean {
  const program = useFeatureFlag(source, STUDIO_V2_FLAG);
  const chat = useFeatureFlag(source, STUDIO_V2_CHAT_FLAG);
  return program === true && chat === true;
}
