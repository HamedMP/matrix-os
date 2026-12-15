/**
 * swarm-stub: featureGate from WS-2 (2773 F1, `packages/gateway/src/public-api/feature-gate.ts`).
 * Until WS-2 lands, Discover reads the local-dev `MATRIX_FLAGS` override only:
 * a comma list of flag ids, `*` for every flag, and `-<flag>` to force one off.
 * Unset means off (fail closed). The integrator replaces this with the real gate.
 */
export const DISCOVERY_FLAGS = {
  studioV2: "studio_v2",
  discover: "studio_v2_discover",
  voice: "discover_voice",
  capture: "discover_capture",
  publicLinks: "discover_public_links",
} as const;

export type DiscoveryFlag = (typeof DISCOVERY_FLAGS)[keyof typeof DISCOVERY_FLAGS];

export interface DiscoveryFeatureGate {
  enabled(flag: DiscoveryFlag): Promise<boolean>;
}

export function createEnvDiscoveryFeatureGate(env: NodeJS.ProcessEnv = process.env): DiscoveryFeatureGate {
  return {
    async enabled(flag) {
      const entries = (env.MATRIX_FLAGS ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
      if (entries.includes(`-${flag}`)) return false;
      return entries.includes("*") || entries.includes(flag);
    },
  };
}

/** Discover's umbrella: `studio_v2 && studio_v2_discover`. */
export async function discoveryEnabled(gate: DiscoveryFeatureGate): Promise<boolean> {
  const [studio, discover] = await Promise.all([gate.enabled(DISCOVERY_FLAGS.studioV2), gate.enabled(DISCOVERY_FLAGS.discover)]);
  return studio && discover;
}
