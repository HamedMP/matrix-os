/**
 * A small seeded property runner for WS-14 model tests. It avoids a new
 * workspace dependency while the swarm shares one lockfile; each failure
 * reports its seed so the case replays exactly.
 */
export interface Gen {
  int(min: number, max: number): number;
  pick<T>(values: readonly T[]): T;
  bool(): boolean;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gen(seed: number): Gen {
  const next = mulberry32(seed);
  return {
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (values) => values[Math.floor(next() * values.length)] as (typeof values)[number],
    bool: () => next() < 0.5,
  };
}

export function forAll(runs: number, property: (g: Gen, seed: number) => void, baseSeed = 0x5eed): void {
  for (let run = 0; run < runs; run += 1) {
    const seed = baseSeed + run;
    try {
      property(gen(seed), seed);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`property failed for seed ${seed}: ${message}`);
    }
  }
}
