/**
 * Growth flag gate on the gateway (D25). The WS-2 feature gate arrives as a
 * composer port (`public-api.featureGate`) and is read lazily at request time;
 * only when no port is provided does the gate fall back to the D5 stub below,
 * which mirrors WS-2's `MATRIX_FLAGS` parsing (comma list, `all`, `-name`) for
 * the chain studio_v2 → studio_v2_growth. Fails closed. A disabled gate answers
 * 503 `unavailable`, never 404.
 */
const UMBRELLA = ['studio_v2', 'studio_v2_growth'] as const;
const MAX_LIST = 4096;

export interface FeatureGatePort {
  isEnabled(flag: string): Promise<boolean>;
}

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

/** `studio_v2_growth` through the port when present (it resolves parents), else the env stub. */
export function createGrowthGate(input: { env: NodeJS.ProcessEnv; port?: () => FeatureGatePort | null; log?: (message: string) => void }) {
  return async function growthEnabled(): Promise<boolean> {
    const gate = input.port?.() ?? null;
    if (!gate) return growthUmbrellaOn(input.env);
    try {
      return await gate.isEnabled('studio_v2_growth');
    } catch (error: unknown) {
      input.log?.(`[growth] feature gate failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return false;
    }
  };
}
