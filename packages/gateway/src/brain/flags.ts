// swarm-stub: featureGate from WS-2 (packages/gateway/src/public-api/feature-gate.ts, flags in
// @matrix-os/contracts/public-api). This mirrors its contract so the swap is mechanical: the same
// flag names, `isEnabled(flag): Promise<boolean>`, a flag is on only when its parents are on,
// MATRIX_FLAGS is comma-separated with `all` and `-name`, and off answers 503, never 404.
// The platform snapshot step of the real gate is not mirrored: only env decides here.

const PARENTS = {
  studio_v2: null,
  studio_v2_brain: "studio_v2",
  brain_company: "studio_v2_brain",
  brain_her: "studio_v2_brain",
  brain_personal_apps: "studio_v2_brain",
} as const;

export type BrainFlag = keyof typeof PARENTS;

/** Same shape as WS-2's `FeatureGate.isEnabled`. */
export interface BrainFeatureGate {
  isEnabled(flag: BrainFlag): Promise<boolean>;
}

const MAX_MATRIX_FLAGS_ENV_CHARS = 4096;

function parseMatrixFlags(raw: string | undefined): { all: boolean; on: Set<string>; off: Set<string> } {
  const on = new Set<string>();
  const off = new Set<string>();
  let all = false;
  if (typeof raw !== "string" || raw.length > MAX_MATRIX_FLAGS_ENV_CHARS) return { all, on, off };
  for (const part of raw.split(",")) {
    const name = part.trim();
    if (!name) continue;
    if (name === "all") all = true;
    else if (name.startsWith("-")) off.add(name.slice(1));
    else on.add(name);
  }
  return { all, on, off };
}

/** Reads MATRIX_FLAGS at call time, so a flag flip needs no restart. */
export function createBrainFeatureGate(env: Readonly<Record<string, string | undefined>> = process.env): BrainFeatureGate {
  return {
    async isEnabled(flag) {
      const parsed = parseMatrixFlags(env.MATRIX_FLAGS);
      let current: BrainFlag | null = flag;
      while (current) {
        if (parsed.off.has(current) || !(parsed.all || parsed.on.has(current))) return false;
        current = PARENTS[current];
      }
      return true;
    },
  };
}

/** Host kill switches (`off` wins over every flag). Ingest kill stops all Brain workers and the watcher. */
export function isBrainIngestKilled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.MATRIX_BRAIN_INGEST_KILL === "1";
}
