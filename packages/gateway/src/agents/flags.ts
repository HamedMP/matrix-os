/**
 * Server gate for Studio v2 agents (spec 2782 Flags), read once at startup.
 *
 * swarm-stub: featureGate("studio_v2_agents") from WS-2 (packages/gateway/src/public-api/feature-gate.ts).
 * Same rules as the real gate so the swap is mechanical: per flag, the host env kill
 * switch (`MATRIX_STUDIO_V2_AGENTS=off`) wins, then the `MATRIX_FLAGS` dev override
 * (comma list, `all` for every flag, `-name` for off), then the platform snapshot
 * (absent in this stub, so off). A flag is on only when its parent `studio_v2` is on.
 * Off answers 503, never 404.
 */
export interface AgentsFlags {
  enabled: boolean;
}

const CHAIN = ["studio_v2", "studio_v2_agents"] as const;
type ChainFlag = (typeof CHAIN)[number];
const KILL_ENV: Partial<Record<ChainFlag, string>> = { studio_v2_agents: "MATRIX_STUDIO_V2_AGENTS" };
const MAX_MATRIX_FLAGS_ENV_CHARS = 4_096;

function parseMatrixFlags(value: string | undefined): Partial<Record<ChainFlag, boolean>> {
  const values: Partial<Record<ChainFlag, boolean>> = {};
  for (const raw of (value ?? "").slice(0, MAX_MATRIX_FLAGS_ENV_CHARS).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    if (name === "all") for (const flag of CHAIN) values[flag] = !off;
    else if ((CHAIN as readonly string[]).includes(name)) values[name as ChainFlag] = !off;
  }
  return values;
}

export function readAgentsFlags(env: Readonly<Record<string, string | undefined>>): AgentsFlags {
  const dev = parseMatrixFlags(env.MATRIX_FLAGS);
  const own = (flag: ChainFlag): boolean => {
    const kill = KILL_ENV[flag];
    if (kill && env[kill]?.trim().toLowerCase() === "off") return false;
    return dev[flag] ?? false;
  };
  return { enabled: CHAIN.every(own) };
}
