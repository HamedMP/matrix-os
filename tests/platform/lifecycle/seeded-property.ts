/**
 * Deterministic property loop until fast-check lands as a root devDependency
 * (request: studio-v2-swarm/requests/ws15-fast-check.md). A failing case
 * reports its seed and run so it can be replayed.
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function forAll<T>(
  generate: (random: () => number) => T,
  check: (value: T) => void,
  options: { runs?: number; seed?: number } = {},
): void {
  const seed = options.seed ?? 0x5eed15;
  const random = mulberry32(seed);
  const runs = options.runs ?? 200;
  for (let run = 0; run < runs; run += 1) {
    const value = generate(random);
    try {
      check(value);
    } catch (error: unknown) {
      throw new Error(`property failed (seed ${seed}, run ${run}) for ${JSON.stringify(value)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

export function pick<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)]!;
}
