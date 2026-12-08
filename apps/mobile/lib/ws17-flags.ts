import { useEffect, useState } from "react";

import { getAnalyticsClient } from "@/lib/analytics";

/**
 * Studio v2 mobile flags (spec 2794 §7). The new IA shows only when both
 * `studio_v2` and `studio_v2_mobile` are on; the sub-flags gate native
 * features under it. Flags come from PostHog; when PostHog is missing, slow
 * (4 s) or failing, the app keeps today's tabs (fail closed).
 */
export const STUDIO_V2_FLAG = "studio_v2";
export const STUDIO_V2_MOBILE_FLAG = "studio_v2_mobile";
export const WS17_SUB_FLAGS = ["ws17_push_actions", "ws17_live_activities", "ws17_widgets", "ws17_watch"] as const;
export type Ws17SubFlag = (typeof WS17_SUB_FLAGS)[number];

const KNOWN_FLAGS: ReadonlySet<string> = new Set([STUDIO_V2_FLAG, STUDIO_V2_MOBILE_FLAG, ...WS17_SUB_FLAGS]);
export const FLAG_RESOLVE_TIMEOUT_MS = 4_000;

export interface FeatureFlagSource {
  reloadFeatureFlagsAsync(): Promise<unknown>;
  isFeatureEnabled(key: string): boolean | undefined;
}

/**
 * Dev builds may turn flags on with `EXPO_PUBLIC_MATRIX_DEV_FLAGS`
 * (comma-separated). Release builds ignore it, and only known flag names count.
 */
export function parseDevFlagOverrides(raw: string | undefined, isDev: boolean): Set<string> {
  if (!isDev || !raw) return new Set();
  return new Set(
    raw.split(",").map((name) => name.trim()).filter((name) => KNOWN_FLAGS.has(name)),
  );
}


function defaultOverrides(): Set<string> {
  return parseDevFlagOverrides(process.env.EXPO_PUBLIC_MATRIX_DEV_FLAGS, typeof __DEV__ !== "undefined" && __DEV__);
}

let resolved: Promise<Set<string>> | null = null;

async function loadFlags(source: FeatureFlagSource | null, overrides: Set<string>): Promise<Set<string>> {
  const enabled = new Set(overrides);
  if (!source) return enabled;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const loaded = await Promise.race([
      source.reloadFeatureFlagsAsync().then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), FLAG_RESOLVE_TIMEOUT_MS);
      }),
    ]);
    if (!loaded) return enabled;
    for (const name of KNOWN_FLAGS) {
      if (source.isFeatureEnabled(name) === true) enabled.add(name);
    }
  } catch (error: unknown) {
    console.warn("[ws17-flags] flag load failed; keeping the current tabs", error instanceof Error ? error.name : typeof error);
  } finally {
    if (timer) clearTimeout(timer);
  }
  return enabled;
}

interface ResolveOptions {
  source?: FeatureFlagSource | null;
  overrides?: Set<string>;
}

/** The enabled Studio v2 flags for this launch, resolved once. */
export function resolveWs17Flags(options: ResolveOptions = {}): Promise<Set<string>> {
  if (!resolved) {
    const source = options.source === undefined ? (getAnalyticsClient() as FeatureFlagSource | null) : options.source;
    resolved = loadFlags(source, options.overrides ?? defaultOverrides());
  }
  return resolved;
}

export async function resolveStudioV2Mobile(options: ResolveOptions = {}): Promise<boolean> {
  const flags = await resolveWs17Flags(options);
  return flags.has(STUDIO_V2_FLAG) && flags.has(STUDIO_V2_MOBILE_FLAG);
}

export async function resolveWs17SubFlag(flag: Ws17SubFlag, options: ResolveOptions = {}): Promise<boolean> {
  const flags = await resolveWs17Flags(options);
  return flags.has(STUDIO_V2_FLAG) && flags.has(STUDIO_V2_MOBILE_FLAG) && flags.has(flag);
}

/** `null` while flags resolve, then whether the Studio v2 IA is on. */
export function useStudioV2Mobile(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    void resolveStudioV2Mobile().then((value) => {
      if (active) setEnabled(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return enabled;
}

export function resetStudioV2MobileForTests(): void {
  resolved = null;
}
