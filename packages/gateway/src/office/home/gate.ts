/** The shared feature gate WS-2 provides on the Studio v2 composer (spec 2780 D25). */
export interface OfficeFeatureGate {
  isEnabled(flag: string): Promise<boolean>;
}

export const OFFICE_FLAG = "studio_v2_office";

const KILL_SWITCH_VALUES: readonly string[] = ["0", "off", "false"];

/**
 * The host kill switch (spec 2788 §5 Flags): `MATRIX_OFFICE_HOME` set to `0`,
 * `off` or `false` (any case, surrounding spaces ignored) turns the office home
 * off on this host, whatever any flag source says.
 */
export function officeHomeKilled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const value = env.MATRIX_OFFICE_HOME?.trim().toLowerCase();
  return value !== undefined && KILL_SWITCH_VALUES.includes(value);
}

/**
 * The host kill switch ({@link officeHomeKilled}) is checked first, before any
 * flag source. Then `studio_v2_office` is read through the composer's
 * `public-api.featureGate` port when it is provided (PostHog and the platform
 * snapshot included), and through the {@link officeHomeEnabled} stub only when
 * it is not. Read on every request, so a port provided after this module
 * started is still used. A gate that throws is `unavailable`: the decision is
 * not known, so the home is neither served nor reported as off.
 */
export function createOfficeGate(
  port: () => OfficeFeatureGate | null,
  env: Readonly<Record<string, string | undefined>> = process.env,
): () => Promise<OfficeGateState> {
  return async () => {
    if (officeHomeKilled(env)) return "disabled";
    const gate = port();
    if (!gate) return officeHomeEnabled(env) ? "enabled" : "disabled";
    try {
      return (await gate.isEnabled(OFFICE_FLAG)) === true ? "enabled" : "disabled";
    } catch (error: unknown) {
      console.warn("[office-home] feature gate unavailable", error instanceof Error ? error.name : "UnknownError");
      return "unavailable";
    }
  };
}

/** On, off by decision (the kill switch or the flag), or `unavailable` when the flag could not be read. */
export type OfficeGateState = "enabled" | "disabled" | "unavailable";
export type OfficeGateReader = () => boolean | OfficeGateState | Promise<boolean | OfficeGateState>;

/** Reads a route's gate once. A boolean is a decision; a gate that throws is `unavailable`. */
export async function readOfficeGate(gate: OfficeGateReader): Promise<OfficeGateState> {
  try {
    const state = await gate();
    return state === true ? "enabled" : state === false ? "disabled" : state;
  } catch (error: unknown) {
    console.warn("[office-home] feature gate unavailable", error instanceof Error ? error.name : "UnknownError");
    return "unavailable";
  }
}

/**
 * Fallback when no shared gate is provided: whether the office homes serve on this host.
 *
 * swarm-stub: featureGate from WS-2 (`packages/gateway/src/public-api/feature-gate.ts`,
 * `createFeatureGate({ env }).isEnabled("studio_v2_office")`, spec 2773 F1).
 * Until it lands on main this follows the same contract minus the platform
 * snapshot, so the swap is mechanical:
 * - the host kill switch (`MATRIX_OFFICE_HOME=0`, `off` or `false`) turns the flag off, whatever else says;
 * - `MATRIX_FLAGS` is a comma list of flag names, `all` turns every flag on, `-name` forces one off;
 * - a flag is on only when its parent chain is on (`studio_v2` → `studio_v2_office`);
 * - anything else is off. Routes answer 503 `unavailable` when off, never 404.
 */
const CHAIN = ["studio_v2", "studio_v2_office"] as const;
const MAX_MATRIX_FLAGS_ENV_CHARS = 4096;

function parseMatrixFlags(value: string | undefined): Map<string, boolean> {
  const values = new Map<string, boolean>();
  if (!value) return values;
  for (const raw of value.slice(0, MAX_MATRIX_FLAGS_ENV_CHARS).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    if (name === "all") for (const flag of CHAIN) values.set(flag, !off);
    else if ((CHAIN as readonly string[]).includes(name)) values.set(name, !off);
  }
  return values;
}

export function officeHomeEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  if (officeHomeKilled(env)) return false;
  const flags = parseMatrixFlags(env.MATRIX_FLAGS);
  return CHAIN.every((flag) => flags.get(flag) === true);
}
