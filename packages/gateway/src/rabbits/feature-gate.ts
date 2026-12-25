// swarm-stub: featureGate from WS-2 (packages/gateway/src/public-api/feature-gate.ts,
// createFeatureGate({ env, ... }).isEnabled(flag)). Same flag names, parent chain,
// MATRIX_FLAGS syntax and kill-switch rule, so the integrator swap is mechanical.

const RABBIT_FLAG_PARENTS = {
  studio_v2: null,
  studio_v2_rabbits: "studio_v2",
  studio_v2_rabbits_webhooks: "studio_v2_rabbits",
  studio_v2_rabbits_triggers_poll: "studio_v2_rabbits",
  studio_v2_rabbits_world: "studio_v2_rabbits",
  studio_v2_rabbits_chat_hatch: "studio_v2_rabbits",
} as const satisfies Record<string, string | null>;
export type RabbitFlag = keyof typeof RABBIT_FLAG_PARENTS;
const RABBIT_FLAGS = Object.keys(RABBIT_FLAG_PARENTS) as RabbitFlag[];

/** The subset of WS-2's `FeatureGate` rabbits use. */
export interface RabbitFeatureGate {
  isEnabled(flag: RabbitFlag): Promise<boolean>;
}

/** `MATRIX_FLAGS`: comma list of names, `all` for every flag, `-name` to force one off. Unknown names are ignored. */
function parseMatrixFlags(value: string | undefined): Partial<Record<RabbitFlag, boolean>> {
  const values: Partial<Record<RabbitFlag, boolean>> = {};
  for (const raw of (value ?? "").slice(0, 4096).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    // `all` never turns on a kill switch (program D19); those need their explicit name.
    if (name === "all") for (const flag of RABBIT_FLAGS) { if (!flag.endsWith("_kill")) values[flag] = !off; }
    else if (name in RABBIT_FLAG_PARENTS) values[name as RabbitFlag] = !off;
  }
  return values;
}

/**
 * Per flag: host kill switch (`MATRIX_FEATURE_RABBITS=off` for the rabbit chain)
 * → `MATRIX_FLAGS` → off (no platform snapshot in the stub). A flag is on only
 * when its whole parent chain is on.
 */
export function envRabbitFeatureGate(env: Readonly<Record<string, string | undefined>>): RabbitFeatureGate {
  const dev = parseMatrixFlags(env.MATRIX_FLAGS);
  const own = (flag: RabbitFlag): boolean => {
    if (flag === "studio_v2_rabbits" && env.MATRIX_FEATURE_RABBITS?.trim().toLowerCase() === "off") return false;
    return dev[flag] ?? false;
  };
  const chain = (flag: RabbitFlag): boolean => {
    const parent: RabbitFlag | null = RABBIT_FLAG_PARENTS[flag];
    return own(flag) && (parent === null || chain(parent));
  };
  return { isEnabled: async (flag) => chain(flag) };
}
