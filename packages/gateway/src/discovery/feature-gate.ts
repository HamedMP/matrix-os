import type { StudioV2Port } from "../server/studio-v2-startup.js";

/**
 * swarm-stub: featureGate from WS-2 (2773 F1, `packages/gateway/src/public-api/feature-gate.ts`,
 * `createFeatureGate({ env, ... }).isEnabled(flag)`). Same flag ids, same parent
 * rule and the same `MATRIX_FLAGS` syntax (comma list, `all`, `-name` forces off),
 * so the swap is mechanical. Unset means off (fail closed); off answers 503.
 */
export const DISCOVERY_FLAGS = {
  studioV2: "studio_v2",
  discover: "studio_v2_discover",
  voice: "discover_voice",
  capture: "discover_capture",
  publicLinks: "discover_public_links",
} as const;

export type DiscoveryFlag = (typeof DISCOVERY_FLAGS)[keyof typeof DISCOVERY_FLAGS];

const PARENT: Record<DiscoveryFlag, DiscoveryFlag | null> = {
  studio_v2: null,
  studio_v2_discover: "studio_v2",
  discover_voice: "studio_v2_discover",
  discover_capture: "studio_v2_discover",
  discover_public_links: "studio_v2_discover",
};

export interface DiscoveryFeatureGate {
  isEnabled(flag: DiscoveryFlag): Promise<boolean>;
}

export function createEnvDiscoveryFeatureGate(env: Readonly<Record<string, string | undefined>> = process.env): DiscoveryFeatureGate {
  const own = (flag: DiscoveryFlag) => {
    const entries = (env.MATRIX_FLAGS ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
    if (entries.includes(`-${flag}`)) return false;
    // Kill switches (`*_kill`) turn on only by explicit name, never through `all` (program D19).
    if (flag.endsWith("_kill")) return entries.includes(flag);
    return entries.includes("all") || entries.includes("*") || entries.includes(flag);
  };
  return {
    async isEnabled(flag) {
      for (let current: DiscoveryFlag | null = flag; current; current = PARENT[current]) if (!own(current)) return false;
      return true;
    },
  };
}

/** Discover's umbrella: `studio_v2_discover`, which requires `studio_v2`. */
export async function discoveryEnabled(gate: DiscoveryFeatureGate): Promise<boolean> {
  const [studio, discover] = await Promise.all([gate.isEnabled(DISCOVERY_FLAGS.studioV2), gate.isEnabled(DISCOVERY_FLAGS.discover)]);
  return studio && discover;
}

/** WS-2's flag reader as other modules see it through the composer (program D25). */
export interface PortFeatureGate {
  isEnabled(flag: string): Promise<boolean>;
}
// Same id and shape as WS-2's port; import the producer's token once it is on main.
export const FEATURE_GATE_PORT: StudioV2Port<PortFeatureGate> = { id: "public-api.featureGate" };

/**
 * D25: ask WS-2's gate (PostHog flags behind it) at request time; only when the port is
 * absent fall back to the MATRIX_FLAGS stub. A gate that throws counts as off (fail closed).
 */
export function createPortedDiscoveryFeatureGate(
  getPort: () => PortFeatureGate | null,
  fallback: DiscoveryFeatureGate,
  warn: (event: string, error: unknown) => void = (event, error) => console.warn(`[discovery] ${event}`, error instanceof Error ? error.name : "UnknownError"),
): DiscoveryFeatureGate {
  return {
    async isEnabled(flag) {
      const port = getPort();
      if (!port) return fallback.isEnabled(flag);
      try {
        return (await port.isEnabled(flag)) === true;
      } catch (error: unknown) {
        warn("discovery_flag_read_failed", error);
        return false;
      }
    },
  };
}
