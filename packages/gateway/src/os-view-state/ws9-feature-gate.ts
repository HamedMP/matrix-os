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
  studio_v2_brain: WS9_FLAGS.umbrella,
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

/**
 * D25: the composer's `public-api.featureGate` port (WS-2) is the source of
 * truth, so PostHog reaches WS-9's flags. It is read lazily on every check;
 * only when no gate is provided does the `MATRIX_FLAGS` stub above decide.
 */
export interface Ws9FeatureGate {
  isEnabled(flag: string): Promise<boolean>;
}

/** Same id and shape as WS-2's port token (type-only import keeps the composer out of this file's graph). */
export const FEATURE_GATE_PORT: import("../server/studio-v2-startup.js").StudioV2Port<Ws9FeatureGate> = { id: "public-api.featureGate" };

type GateSource = () => Ws9FeatureGate | null;
let gateSource: GateSource | null = null;

/** The WS-9 module points the gate at the composer's ports; returns the undo for shutdown. */
export function setWs9FeatureGateSource(source: GateSource): () => void {
  gateSource = source;
  return () => { if (gateSource === source) gateSource = null; };
}

/**
 * Whether a WS-9 flag is on. A gate failure fails closed: a feature reads as
 * off and a kill switch reads as on (killed).
 */
export async function ws9FlagOn(flag: string, env: Env = process.env, source: GateSource | null = gateSource): Promise<boolean> {
  const gate = source?.() ?? null;
  if (!gate) return ws9FlagEnabled(flag, env);
  try {
    return (await gate.isEnabled(flag)) === true;
  } catch (error: unknown) {
    console.warn("[ws9] Feature gate failed:", error instanceof Error ? error.name : "UnknownError");
    return flag.endsWith("_kill");
  }
}

/**
 * Copy and move between computers are switched off: the kill flag, or
 * `MATRIX_WS9_FILE_TRANSFER=off` on this computer (the operator's switch, which
 * needs no flag service).
 */
export async function fileTransferKilled(env: Env = process.env): Promise<boolean> {
  if (env.MATRIX_WS9_FILE_TRANSFER?.trim().toLowerCase() === "off") return true;
  return ws9FlagOn(WS9_FLAGS.fileTransferKill, env);
}

/** `studio_v2` and `studio_v2_ws9` both on, through the gate. */
export async function ws9FeatureOn(env: Env = process.env): Promise<boolean> {
  return (await ws9FlagOn(WS9_FLAGS.umbrella, env)) && ws9FlagOn(WS9_FLAGS.workstream, env);
}
