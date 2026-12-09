import { defineStudioV2Port } from "../server/studio-v2-startup.js";

// The gateway's PostHog flags come from WS-2's feature gate (spec 2773 F1:
// host kill switch, MATRIX_FLAGS, then the owner's platform snapshot of the
// PostHog flags), read through the `public-api.featureGate` port. Until WS-2
// provides that port, only MATRIX_FLAGS can turn a flag on: fail closed.
// Same contract either way: a flag is on only when it and its parents are on;
// the host kill switch wins; off means 503 `unavailable`, never 404.

/** What WS-2 provides on `public-api.featureGate` (its `FeatureGate.isEnabled`). */
export interface PlatformFlagReader {
  isEnabled(flag: MobileFlag): Promise<boolean>;
}

export const STUDIO_V2_FEATURE_GATE_PORT = defineStudioV2Port<PlatformFlagReader>("public-api.featureGate");

const PARENTS: Record<string, string | null> = {
  studio_v2: null,
  studio_v2_mobile: "studio_v2",
  ws17_push_actions: "studio_v2_mobile",
  ws17_live_activities: "studio_v2_mobile",
  ws17_widgets: "studio_v2_mobile",
  ws17_watch: "studio_v2_mobile",
};
const KILL_ENV: Record<string, string> = {
  ws17_push_actions: "MATRIX_MOBILE_ACTIONS_ENABLED",
  ws17_live_activities: "MATRIX_LIVE_ACTIVITY_ENABLED",
};

export type MobileFlag = "studio_v2_mobile" | "ws17_push_actions" | "ws17_live_activities" | "ws17_widgets" | "ws17_watch";

function parseMatrixFlags(value: string | undefined): Record<string, boolean> {
  const values: Record<string, boolean> = {};
  for (const raw of (value ?? "").slice(0, 4096).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    // D19: `all` never turns on a kill switch (`*_kill`).
    if (name === "all") for (const flag of Object.keys(PARENTS)) { if (!flag.endsWith("_kill")) values[flag] = !off; }
    else if (Object.hasOwn(PARENTS, name)) values[name] = !off;
  }
  return values;
}

export interface MobileFeatureGate {
  isEnabled(flag: MobileFlag): Promise<boolean>;
}

function killed(env: Readonly<Record<string, string | undefined>>, flag: string): boolean {
  let current: string | null = flag;
  while (current !== null) {
    const kill = KILL_ENV[current];
    if (kill && env[kill] === "off") return true;
    current = PARENTS[current] ?? null;
  }
  return false;
}

/**
 * `platform` is read at call time (the port may be provided after this module
 * starts). With it, the reader decides (it applies MATRIX_FLAGS and parents
 * itself); without it, MATRIX_FLAGS alone.
 */
export function createMobileFeatureGate(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: () => PlatformFlagReader | null = () => null,
): MobileFeatureGate {
  return {
    async isEnabled(flag) {
      if (killed(env, flag)) return false;
      const reader = platform();
      if (reader) {
        try {
          return (await reader.isEnabled(flag)) === true;
        } catch (error: unknown) {
          console.warn("[mobile] feature flag read failed", error instanceof Error ? error.name : typeof error);
          return false;
        }
      }
      const dev = parseMatrixFlags(env.MATRIX_FLAGS);
      let current: string | null = flag;
      while (current !== null) {
        if (dev[current] !== true) return false;
        current = PARENTS[current] ?? null;
      }
      return true;
    },
  };
}
