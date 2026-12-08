/**
 * Whether the office homes serve on this host.
 *
 * swarm-stub: featureGate from WS-2 (`packages/gateway/src/public-api/feature-gate.ts`, spec 2773 F1).
 * Until it lands this reads the same inputs in the same order, minus the
 * platform snapshot: the host kill switch `MATRIX_OFFICE_HOME` (`0`/`off`
 * turns the routes off, `1`/`on` turns them on), then the local-dev
 * `MATRIX_FLAGS` list, which must name both `studio_v2` and
 * `studio_v2_office`. Anything else is off.
 */
export function officeHomeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const kill = env.MATRIX_OFFICE_HOME?.trim().toLowerCase();
  if (kill === "0" || kill === "off" || kill === "false") return false;
  if (kill === "1" || kill === "on" || kill === "true") return true;
  const flags = new Set((env.MATRIX_FLAGS ?? "").split(/[\s,]+/).filter(Boolean));
  return flags.has("studio_v2") && flags.has("studio_v2_office");
}
