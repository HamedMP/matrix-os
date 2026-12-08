import { WS9_FLAGS } from "@matrix-os/contracts";

// swarm-stub: featureGate from WS-2 (spec 2773 F1; `packages/gateway/src/public-api/feature-gate.ts`,
// `createFeatureGate({ env }).isEnabled("studio_v2_ws9")`). It follows that contract's dev path:
// `MATRIX_FLAGS` is a comma list of flag names, `all` turns every flag on and `-name` forces one
// off; a flag is on only when its parent chain is on; no list means off (fail closed). The
// platform snapshot is WS-2's and is not read here. The integrator swaps this file for the gate.
const MAX_FLAGS_LENGTH = 4096;

type Env = Readonly<Record<string, string | undefined>>;

const PARENTS: Readonly<Record<string, string | null>> = {
  [WS9_FLAGS.umbrella]: null,
  [WS9_FLAGS.workstream]: WS9_FLAGS.umbrella,
  [WS9_FLAGS.routedBrowserKill]: WS9_FLAGS.workstream,
  [WS9_FLAGS.fileTransferKill]: WS9_FLAGS.workstream,
};

function devOverride(env: Env): Map<string, boolean> {
  const values = new Map<string, boolean>();
  for (const raw of (env.MATRIX_FLAGS ?? "").slice(0, MAX_FLAGS_LENGTH).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    if (name === "all") {
      // `all` turns features on; a kill switch is only ever set by name.
      for (const flag of Object.keys(PARENTS)) if (!flag.endsWith("_kill")) values.set(flag, !off);
    } else if (name in PARENTS) {
      values.set(name, !off);
    }
  }
  return values;
}

export function ws9FlagEnabled(flag: string, env: Env = process.env): boolean {
  if (!(flag in PARENTS)) return false;
  const values = devOverride(env);
  for (let current: string | null = flag; current !== null; current = PARENTS[current] ?? null) {
    if (values.get(current) !== true) return false;
  }
  return true;
}

/** `studio_v2` and `studio_v2_ws9` both on. */
export function ws9FeatureEnabled(env: Env = process.env): boolean {
  return ws9FlagEnabled(WS9_FLAGS.workstream, env);
}
