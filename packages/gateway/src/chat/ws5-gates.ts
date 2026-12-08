/**
 * WS-5 server gates (spec 2783 "Kill switches"). A disabled gate answers 503 `unavailable`, never 404.
 *
 * swarm-stub: featureGate from WS-2 (`packages/gateway/src/public-api/feature-gate.ts`, `createFeatureGate(...)
 * .isEnabled(flag)`, registry `STUDIO_V2_FLAGS` in `@matrix-os/contracts/public-api`). This stub follows the same
 * contract so the swap is mechanical: per flag, host kill switch (`off` wins) → `MATRIX_FLAGS` dev override
 * (comma-separated, `all`, `-name` for off) → off; a flag is on only when every parent is on. It has no platform
 * snapshot, so outside dev builds every flag reads off until WS-2 lands.
 */
export type Ws5Flag = "studio_v2_chat" | "chat_memory_learning" | "chat_file_restore";
type KnownFlag = "studio_v2" | Ws5Flag;

const PARENT: Record<KnownFlag, KnownFlag | null> = {
  studio_v2: null,
  studio_v2_chat: "studio_v2",
  chat_memory_learning: "studio_v2_chat",
  chat_file_restore: "studio_v2_chat",
};
/** Host kill switches scoped to a flag and its children. `MATRIX_CHAT_BRANCHING` is route-scoped: see `chatBranchingEnabled`. */
const KILL_ENV: Partial<Record<KnownFlag, string>> = {
  chat_memory_learning: "MATRIX_MEMORY_LEARNING",
};
const MAX_MATRIX_FLAGS_ENV_CHARS = 4096;

function devOverride(value: string | undefined): Partial<Record<string, boolean>> {
  const values: Partial<Record<string, boolean>> = {};
  if (!value) return values;
  for (const raw of value.slice(0, MAX_MATRIX_FLAGS_ENV_CHARS).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    if (name === "all") for (const flag of Object.keys(PARENT)) values[flag] = !off;
    else if (name in PARENT) values[name] = !off;
  }
  return values;
}

export function ws5GateEnabled(flag: Ws5Flag, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const override = devOverride(env.MATRIX_FLAGS);
  const own = (name: KnownFlag) => {
    const kill = KILL_ENV[name];
    if (kill && env[kill]?.trim().toLowerCase() === "off") return false;
    return override[name] ?? false;
  };
  for (let current: KnownFlag | null = flag; current; current = PARENT[current]) {
    if (!own(current)) return false;
  }
  return true;
}

/**
 * Fork, rewind and from-terminal (spec 2783 "Kill switches"): on with `studio_v2_chat`, and `MATRIX_CHAT_BRANCHING=off`
 * turns off only these routes. Memory, recall, learning and master chats keep the shared Studio flag.
 */
export function chatBranchingEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  if (env.MATRIX_CHAT_BRANCHING?.trim().toLowerCase() === "off") return false;
  return ws5GateEnabled("studio_v2_chat", env);
}
