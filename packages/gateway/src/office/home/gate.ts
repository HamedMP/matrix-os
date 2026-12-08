/**
 * Whether the office homes serve on this host (`studio_v2_office`).
 *
 * swarm-stub: featureGate from WS-2 (`packages/gateway/src/public-api/feature-gate.ts`,
 * `createFeatureGate({ env }).isEnabled("studio_v2_office")`, spec 2773 F1).
 * Until it lands on main this follows the same contract minus the platform
 * snapshot, so the swap is mechanical:
 * - the host kill switch `MATRIX_OFFICE_HOME=off` turns the flag off, whatever else says;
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
  if (env.MATRIX_OFFICE_HOME?.trim().toLowerCase() === "off") return false;
  const flags = parseMatrixFlags(env.MATRIX_FLAGS);
  return CHAIN.every((flag) => flags.get(flag) === true);
}
