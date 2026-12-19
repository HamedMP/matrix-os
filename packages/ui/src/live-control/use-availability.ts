import { useEffect, useState } from "react";
import { LIVE_CONTROL_FEATURE_FLAG, LiveControlCapabilitiesSchema } from "@matrix-os/contracts/live-control";
import { useFeatureFlag, type FeatureFlagSource } from "../feature-flags.js";

/**
 * Whether Live Control can be offered here: the client flag is on and the
 * owner's computer reports the feature ready. False while either is unknown,
 * so nothing for Live Control shows where it could not work.
 */
export function useLiveControlAvailable(loadCapabilities: (signal: AbortSignal) => Promise<unknown>, featureFlags?: FeatureFlagSource): boolean {
  const flag = useFeatureFlag(featureFlags, LIVE_CONTROL_FEATURE_FLAG);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (flag !== true) return;
    const controller = new AbortController();
    loadCapabilities(controller.signal).then((body) => {
      const parsed = LiveControlCapabilitiesSchema.safeParse(body);
      if (!controller.signal.aborted) setReady(parsed.success && parsed.data.status === "ready");
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[live-control] capabilities unavailable", error instanceof Error ? error.name : "UnknownError");
      setReady(false);
    });
    return () => controller.abort();
    // The loader is host-supplied and may be a fresh function each render; the flag decides when to ask.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flag]);
  return flag === true && ready;
}
