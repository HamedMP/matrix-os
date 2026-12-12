// swarm-stub: featureGate("studio_v2_voice") from WS-2 (packages/gateway/src/public-api/feature-gate.ts).
// Same semantics for the WS-14 flags: the host kill switch MATRIX_VOICE_LIVE_ENABLED=off
// wins, then the MATRIX_FLAGS dev override (`all`, names, `-name`), then the platform
// snapshot (not fetched here yet, so off). A flag is on only when its parents are on.
const PARENT: Record<string, string | null> = { studio_v2: null, studio_v2_voice: "studio_v2", studio_v2_voice_local_stt: "studio_v2_voice" };
const MAX_MATRIX_FLAGS_CHARS = 4096;

function parse(value: string | undefined): Map<string, boolean> {
  const values = new Map<string, boolean>();
  for (const raw of (value ?? "").slice(0, MAX_MATRIX_FLAGS_CHARS).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    if (name === "all") for (const flag of Object.keys(PARENT)) values.set(flag, !off);
    else if (Object.hasOwn(PARENT, name)) values.set(name, !off);
  }
  return values;
}

export type VoiceGatewayFlag = "studio_v2_voice" | "studio_v2_voice_local_stt";

/**
 * The host's own switch (`MATRIX_VOICE_LIVE_ENABLED=off`). It is this computer's
 * capability, not a rollout flag: no flag source, WS-2's gate included, turns it back on.
 */
export function isVoiceHostEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.MATRIX_VOICE_LIVE_ENABLED?.trim().toLowerCase() !== "off";
}

/** The flags voice admission needs, parent first; every one must be on. */
export const VOICE_ADMISSION_FLAGS = ["studio_v2", "studio_v2_voice"] as const;

export function isVoiceFlagEnabled(flag: VoiceGatewayFlag, env: NodeJS.ProcessEnv): boolean {
  if (!isVoiceHostEnabled(env)) return false;
  const dev = parse(env.MATRIX_FLAGS);
  let current: string | null = flag;
  while (current) {
    if (dev.get(current) !== true) return false;
    current = PARENT[current] ?? null;
  }
  return true;
}
