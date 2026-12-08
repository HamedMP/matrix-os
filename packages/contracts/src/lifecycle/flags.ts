/**
 * swarm-stub: STUDIO_V2_FLAGS / parseMatrixFlagsEnv / resolveStudioV2Flags from
 * WS-2 (`@matrix-os/contracts/public-api`, commit eeef3281ad, not on main yet).
 *
 * Same names and rules as the real contract, limited to WS-15's subtree:
 * `MATRIX_FLAGS` is a comma list, `all` turns every flag on, `-name` forces
 * one off, unknown names are ignored, and a flag is on only when its whole
 * parent chain is on. Unset means off. Swap to the WS-2 exports once ENG-635
 * is on main; callers keep the same flag names.
 */
const LIFECYCLE_FLAG_PARENTS = {
  studio_v2: null,
  studio_v2_lifecycle: "studio_v2",
  free_upgrade_enabled: "studio_v2_lifecycle",
  plan_change: "studio_v2_lifecycle",
  account_pool_autoswitch: "studio_v2_lifecycle",
} as const;

export type LifecycleFlag = keyof typeof LIFECYCLE_FLAG_PARENTS;
export const LIFECYCLE_FLAG_NAMES = Object.keys(LIFECYCLE_FLAG_PARENTS) as LifecycleFlag[];
export const MAX_MATRIX_FLAGS_ENV_CHARS = 4096;

function isLifecycleFlag(name: string): name is LifecycleFlag {
  return Object.hasOwn(LIFECYCLE_FLAG_PARENTS, name);
}

export function parseLifecycleFlagsEnv(value: string | undefined | null): Partial<Record<LifecycleFlag, boolean>> {
  const values: Partial<Record<LifecycleFlag, boolean>> = {};
  if (!value) return values;
  for (const raw of value.slice(0, MAX_MATRIX_FLAGS_ENV_CHARS).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    if (name === "all") {
      for (const flag of LIFECYCLE_FLAG_NAMES) values[flag] = !off;
    } else if (isLifecycleFlag(name)) values[name] = !off;
  }
  return values;
}

/** On only when the flag and every ancestor are on in `MATRIX_FLAGS`. */
export function lifecycleFlagEnabled(flag: LifecycleFlag, matrixFlags: string | undefined | null): boolean {
  const values = parseLifecycleFlagsEnv(matrixFlags);
  let current: LifecycleFlag | null = flag;
  while (current !== null) {
    if (values[current] !== true) return false;
    current = LIFECYCLE_FLAG_PARENTS[current];
  }
  return true;
}
