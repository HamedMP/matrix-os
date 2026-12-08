/**
 * swarm-stub: featureGate from WS-2 (2773 F1, `packages/gateway/src/public-api/feature-gate.ts`).
 * Mirrors the real contract so the swap is mechanical: `MATRIX_FLAGS` is comma-separated with
 * `all` and `-name` for off, a flag is on only when its whole parent chain is on, and the platform
 * snapshot (absent here) would sit after the dev override. Off answers 503 `unavailable`, never 404.
 */
const STORE_FLAG_PARENTS = {
  studio_v2: null,
  studio_v2_store: "studio_v2",
  matrix_store: "studio_v2_store",
  matrix_store_install: "studio_v2_store",
  matrix_store_publish: "studio_v2_store",
} as const;

export type StoreFlag = keyof typeof STORE_FLAG_PARENTS;
const STORE_FLAG_NAMES = Object.keys(STORE_FLAG_PARENTS) as StoreFlag[];
const MAX_MATRIX_FLAGS_ENV_CHARS = 4096;

export function parseMatrixFlags(value: string | undefined): Partial<Record<StoreFlag, boolean>> {
  const values: Partial<Record<StoreFlag, boolean>> = {};
  if (!value) return values;
  for (const raw of value.slice(0, MAX_MATRIX_FLAGS_ENV_CHARS).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    // D19: "all" never turns on a kill switch; those need their explicit name.
    if (name === "all") { for (const flag of STORE_FLAG_NAMES) if (!flag.endsWith("_kill")) values[flag] = !off; }
    else if (Object.hasOwn(STORE_FLAG_PARENTS, name)) values[name as StoreFlag] = !off;
  }
  return values;
}

export function isStoreFlagEnabled(flag: StoreFlag, env: NodeJS.ProcessEnv = process.env): boolean {
  const values = parseMatrixFlags(env.MATRIX_FLAGS);
  for (let current: StoreFlag | null = flag; current; current = STORE_FLAG_PARENTS[current]) {
    if (values[current] !== true) return false;
  }
  return true;
}

/** The Store umbrella: `studio_v2 && studio_v2_store`. */
export function isStoreEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isStoreFlagEnabled("studio_v2_store", env);
}
