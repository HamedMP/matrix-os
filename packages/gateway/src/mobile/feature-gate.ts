// swarm-stub: featureGate from WS-2 (packages/gateway/src/public-api/feature-gate.ts)
// Same contract: a flag is on only when it and its parents are on; MATRIX_FLAGS
// is a comma list with `all` and `-name`; the host kill switch wins; off means
// 503 `unavailable`, never 404.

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
  isEnabled(flag: MobileFlag): boolean;
}

export function createMobileFeatureGate(env: NodeJS.ProcessEnv = process.env, platformValues: () => Record<string, boolean> = () => ({})): MobileFeatureGate {
  return {
    isEnabled(flag) {
      const dev = parseMatrixFlags(env.MATRIX_FLAGS);
      const platform = platformValues();
      let current: string | null = flag;
      while (current !== null) {
        const kill = KILL_ENV[current];
        if (kill && env[kill] === "off") return false;
        const value = dev[current] ?? platform[current];
        if (value !== true) return false;
        current = PARENTS[current] ?? null;
      }
      return true;
    },
  };
}
