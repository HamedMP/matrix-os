import { useState } from "react";
import { mobileFlagEnabled, parseMobileFlagOverrides } from "@matrix-os/contracts/mobile";
import { useFeatureFlag } from "@matrix-os/ui/feature-flags";

import { getShellFeatureFlagSource } from "@/lib/posthog-client";

/**
 * Web Mobile shows Studio v2 only with `studio_v2` and `studio_v2_mobile`
 * (spec 2794 §7). `NEXT_PUBLIC_MATRIX_FLAGS` (MATRIX_FLAGS syntax) turns them
 * on in dev builds; without PostHog and without the override, it stays off.
 */
/** Dev overrides only: a production bundle always follows PostHog, so the remote off switch works. */
export function webMobileFlagOverrides(raw: string | undefined, nodeEnv: string | undefined): Record<string, boolean> {
  return nodeEnv === "production" ? {} : parseMobileFlagOverrides(raw);
}

/** More → Store needs `studio_v2` + `studio_v2_store` (WS-8 D32); off while unknown. */
export function useWebMobileStoreFlag(): boolean {
  const [source] = useState(() => getShellFeatureFlagSource());
  const program = useFeatureFlag(source, "studio_v2");
  const store = useFeatureFlag(source, "studio_v2_store");
  const overrides = webMobileFlagOverrides(process.env.NEXT_PUBLIC_MATRIX_FLAGS, process.env.NODE_ENV);
  if (Object.keys(overrides).length > 0) return mobileFlagEnabled("studio_v2_store", overrides);
  return mobileFlagEnabled("studio_v2_store", { studio_v2: program === true, studio_v2_store: store === true });
}

export function useWebMobileStudioFlag(): boolean | null {
  const [source] = useState(() => getShellFeatureFlagSource());
  const program = useFeatureFlag(source, "studio_v2");
  const mobile = useFeatureFlag(source, "studio_v2_mobile");
  const overrides = webMobileFlagOverrides(process.env.NEXT_PUBLIC_MATRIX_FLAGS, process.env.NODE_ENV);
  if (Object.keys(overrides).length > 0) return mobileFlagEnabled("studio_v2_mobile", overrides);
  if (!source) return false;
  if (program === null || mobile === null) return null;
  return mobileFlagEnabled("studio_v2_mobile", { studio_v2: program, studio_v2_mobile: mobile });
}
