/**
 * swarm-stub: featureGate(flag) from WS-2 (`packages/gateway/src/public-api/feature-gate.ts`).
 * Mirrors WS-2's `MATRIX_FLAGS` parsing (comma list, `all`, `-name` to force
 * off) for the umbrella chain studio_v2 → studio_v2_growth. A disabled gate
 * answers 503 `unavailable`, never 404.
 */
const UMBRELLA = ['studio_v2', 'studio_v2_growth'] as const;
const MAX_LIST = 4096;

export function growthUmbrellaOn(env: NodeJS.ProcessEnv): boolean {
  const value = env.MATRIX_FLAGS;
  if (!value) return false;
  const flags = new Map<string, boolean>();
  for (const raw of value.slice(0, MAX_LIST).split(',')) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith('-');
    const name = off ? item.slice(1) : item;
    if (name === 'all') for (const flag of UMBRELLA) flags.set(flag, !off);
    else flags.set(name, !off);
  }
  return UMBRELLA.every((flag) => flags.get(flag) === true);
}
